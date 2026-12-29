import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { basename, dirname, join, relative, sep } from 'node:path'
import { finished } from 'node:stream/promises'
import { app, net } from 'electron'
import type { UpdateManifest, UpdateApplyRequest, UpdateApplyResult, UpdateStatus } from '../shared/update'
import { UPDATE_MANIFEST_URL } from '../shared/update'
import { isNewerVersion, parseUpdateManifest } from './update-manifest'
import { inspectPortableZip, type PortableZipInspection } from './portable-zip'

const ALLOWED_UPDATE_HOSTS: Record<string, true> = {
  'github.com': true,
  'release-assets.githubusercontent.com': true,
}
const MAX_MANIFEST_BYTES = 64 * 1024
const AUTO_CHECK_INTERVAL = 24 * 60 * 60 * 1000
const BACKUP_MARKER = '.parallax-update-backup'

interface ReadyRecord {
  manifest: UpdateManifest
  entries: PortableZipInspection['entries']
}

interface UpdateManagerOptions {
  currentVersion: string
  onStatus: (status: UpdateStatus) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertUpdateUrl(value: string): URL {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    !Object.hasOwn(ALLOWED_UPDATE_HOSTS, url.hostname) ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password
  ) {
    throw new Error(`更新地址不受信任：${url.hostname}`)
  }
  return url
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export class UpdateManager {
  readonly currentVersion: string
  private readonly onStatus: (status: UpdateStatus) => void
  private readonly appRoot: string
  private readonly workRoot: string
  private readonly stagingPath: string
  private readonly extractPath: string
  private readonly zipPath: string
  private readonly partialPath: string
  private readonly helperPath: string
  private readonly backupPath: string
  private readonly requestPath: string
  private readonly resultPath: string
  private readonly readyPath: string
  private readonly manifestPath: string
  private readonly lastCheckPath: string
  private status: UpdateStatus
  private candidate: UpdateManifest | null = null
  private readyRecord: ReadyRecord | null = null
  private downloading = false
  private applying = false
  private downloadController: AbortController | null = null

  constructor(options: UpdateManagerOptions) {
    this.currentVersion = options.currentVersion
    this.onStatus = options.onStatus
    this.appRoot = dirname(app.getPath('exe'))
    const parent = dirname(this.appRoot)
    const stem = basename(this.appRoot)
    this.workRoot = join(parent, `.${stem}-update`)
    this.stagingPath = join(this.workRoot, 'staging')
    this.extractPath = join(this.workRoot, 'extracting')
    this.zipPath = join(this.workRoot, 'update.zip')
    this.partialPath = join(this.workRoot, 'update.zip.part')
    this.helperPath = join(this.workRoot, 'update-helper.ps1')
    this.backupPath = join(parent, `.${stem}-backup`)
    this.requestPath = join(this.workRoot, 'apply-request.json')
    this.resultPath = join(this.workRoot, 'result.json')
    this.readyPath = join(this.workRoot, 'ready.json')
    this.manifestPath = join(this.workRoot, 'manifest.json')
    this.lastCheckPath = join(this.workRoot, 'last-check.json')
    this.status = { state: 'idle', currentVersion: this.currentVersion }
  }

  getStatus(): UpdateStatus {
    return this.status
  }

  private setStatus(state: UpdateStatus['state'], extra: Partial<UpdateStatus> = {}): UpdateStatus {
    this.status = { state, currentVersion: this.currentVersion, ...extra }
    this.onStatus(this.status)
    return this.status
  }

  async initialize(): Promise<void> {
    if (!app.isPackaged || process.platform !== 'win32') return
    let restoredResult = false
    try {
      const ready = await this.readReadyRecord()
      if (ready && isNewerVersion(ready.manifest.version, this.currentVersion)) {
        await this.verifyExtractedTree(ready.entries, this.stagingPath)
        this.readyRecord = ready
        this.candidate = ready.manifest
        this.setStatus('ready', {
          availableVersion: ready.manifest.version,
          releaseUrl: ready.manifest.releaseUrl,
          message: '更新已下载并验证，可以在方便时重启完成更新。',
        })
      } else {
        if (ready) await rm(this.readyPath, { force: true })
        const result = await this.readApplyResult()
        if (result) {
          restoredResult = true
          this.setStatus(result.state === 'success' ? 'updated' : 'rolled-back', {
            availableVersion: result.version,
            message: result.message,
          })
          await rm(this.resultPath, { force: true })
        }
      }
    } catch (error) {
      this.setStatus('error', { message: `恢复更新状态失败：${errorMessage(error)}` })
      return
    }

    if (this.status.state === 'ready' || restoredResult) return
    const lastCheck = await this.readLastCheck()
    if (Date.now() - lastCheck < AUTO_CHECK_INTERVAL) return
    setTimeout(() => {
      if (this.status.state === 'idle') void this.check()
    }, 5000)
  }

  async acknowledgeSuccessfulLaunch(): Promise<void> {
    if (!app.isPackaged || process.platform !== 'win32') return
    try {
      if (await pathExists(this.requestPath)) {
        const request = JSON.parse(await readFile(this.requestPath, 'utf8')) as UpdateApplyRequest
        if (request.expectedVersion !== this.currentVersion) {
          const result = await this.readApplyResult()
          if (result?.state === 'rolled-back') {
            await rm(this.requestPath, { force: true })
            this.setStatus('rolled-back', { availableVersion: result.version, message: result.message })
            return
          }
          throw new Error(`更新版本不匹配：期望 ${request.expectedVersion}，实际 ${this.currentVersion}`)
        }
        const result: UpdateApplyResult = { state: 'success', version: this.currentVersion }
        await writeFile(this.resultPath, JSON.stringify(result, null, 2), 'utf8')
        await rm(this.requestPath, { force: true })
        this.setStatus('updated', { availableVersion: this.currentVersion })
      }
    } catch (error) {
      this.setStatus('error', { message: `确认更新结果失败：${errorMessage(error)}` })
    }
  }

  async check(): Promise<UpdateStatus> {
    if (!app.isPackaged || process.platform !== 'win32') {
      return this.setStatus('error', { message: '自动更新仅在 Windows 桌面版中可用。' })
    }
    if (this.downloading || this.applying || this.status.state === 'ready') return this.status
    this.setStatus('checking')
    try {
      const response = await this.fetchResource(UPDATE_MANIFEST_URL, 15_000)
      const text = await this.readLimitedText(response, MAX_MANIFEST_BYTES)
      const manifest = parseUpdateManifest(JSON.parse(text))
      await mkdir(this.workRoot, { recursive: true })
      await writeFile(this.lastCheckPath, JSON.stringify({ checkedAt: Date.now() }), 'utf8')
      if (!isNewerVersion(manifest.version, this.currentVersion)) {
        this.candidate = null
        return this.setStatus('current', { message: '当前已是最新版本。' })
      }
      this.candidate = manifest
      await writeFile(this.manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
      return this.setStatus('available', {
        availableVersion: manifest.version,
        releaseUrl: manifest.releaseUrl,
        message: `发现新版本 ${manifest.version}。`,
      })
    } catch (error) {
      return this.setStatus('error', { message: `检查更新失败：${errorMessage(error)}` })
    }
  }

  download(): UpdateStatus {
    if (this.downloading || this.applying) return this.status
    if (!this.candidate || !this.status.availableVersion) {
      return this.setStatus('error', { message: '请先检查更新。' })
    }
    const manifest = this.candidate
    this.downloading = true
    this.setStatus('downloading', {
      availableVersion: manifest.version,
      releaseUrl: manifest.releaseUrl,
      progress: { receivedBytes: 0, totalBytes: manifest.zipSize },
      message: '正在后台下载，可以继续使用。',
    })
    void this.runDownload(manifest)
    return this.status
  }

  private async runDownload(manifest: UpdateManifest): Promise<void> {
    const controller = new AbortController()
    this.downloadController = controller
    try {
      await mkdir(this.workRoot, { recursive: true })
      await rm(this.partialPath, { force: true })
      await rm(this.extractPath, { recursive: true, force: true })
      await copyFile(join(process.resourcesPath, 'update-helper.ps1'), this.helperPath)
      const response = await this.fetchResource(manifest.zipUrl, 30_000, controller.signal)
      await this.downloadResponse(response, manifest, controller.signal)
      const inspection = await inspectPortableZip(this.zipPath)
      await this.extractZip()
      await this.verifyExtractedTree(inspection.entries, this.extractPath)
      if (await pathExists(this.stagingPath)) await rm(this.stagingPath, { recursive: true, force: true })
      await rename(this.extractPath, this.stagingPath)
      const ready: ReadyRecord = { manifest, entries: inspection.entries }
      await writeFile(this.readyPath, JSON.stringify(ready, null, 2), 'utf8')
      await writeFile(this.manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
      await rm(this.zipPath, { force: true })
      await rm(this.partialPath, { force: true })
      this.readyRecord = ready
      this.setStatus('ready', {
        availableVersion: manifest.version,
        releaseUrl: manifest.releaseUrl,
        message: '更新已下载并验证，可以在方便时重启完成更新。',
      })
    } catch (error) {
      if (!controller.signal.aborted) {
        this.setStatus('error', {
          availableVersion: manifest.version,
          releaseUrl: manifest.releaseUrl,
          message: `下载或准备更新失败：${errorMessage(error)}`,
        })
      }
      await rm(this.partialPath, { force: true }).catch(() => undefined)
      await rm(this.extractPath, { recursive: true, force: true }).catch(() => undefined)
    } finally {
      this.downloadController = null
      this.downloading = false
    }
  }

  async apply(): Promise<UpdateStatus> {
    if (this.applying) return this.status
    if (this.status.state !== 'ready' || !this.readyRecord) {
      return this.setStatus('error', { message: '更新尚未准备完成。' })
    }
    this.applying = true
    try {
      await this.verifyExtractedTree(this.readyRecord.entries, this.stagingPath)
      if (await pathExists(this.backupPath)) {
        if (!(await pathExists(join(this.backupPath, BACKUP_MARKER)))) {
          throw new Error('备份目录已存在且不是由 Parallax 创建，已停止更新。')
        }
        await rm(this.backupPath, { recursive: true, force: true })
      }
      await rm(this.resultPath, { force: true })
      await copyFile(join(process.resourcesPath, 'update-helper.ps1'), this.helperPath)
      const request: UpdateApplyRequest = {
        appRoot: this.appRoot,
        stagingPath: this.stagingPath,
        backupPath: this.backupPath,
        workRoot: this.workRoot,
        processId: process.pid,
        expectedVersion: this.readyRecord.manifest.version,
      }
      await writeFile(this.requestPath, JSON.stringify(request, null, 2), 'utf8')
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          this.helperPath,
          '-Mode',
          'Apply',
          '-RequestPath',
          this.requestPath,
        ],
        { detached: true, stdio: 'ignore', windowsHide: true },
      )
      await once(child, 'spawn')
      child.unref()
      this.setStatus('applying', {
        availableVersion: this.readyRecord.manifest.version,
        message: '正在重启并完成更新。',
      })
      setImmediate(() => app.quit())
      return this.status
    } catch (error) {
      this.applying = false
      return this.setStatus('error', { message: `无法启动更新：${errorMessage(error)}` })
    }
  }

  shutdown(): void {
    if (!this.applying) this.downloadController?.abort()
  }

  private async fetchResource(url: string, timeoutMs: number, outerSignal?: AbortSignal) {
    let current = assertUpdateUrl(url).href
    for (let redirects = 0; redirects <= 5; redirects++) {
      const controller = new AbortController()
      const abort = () => controller.abort()
      if (outerSignal?.aborted) controller.abort()
      outerSignal?.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await net.fetch(current, {
          redirect: 'manual',
          cache: 'no-store',
          signal: controller.signal,
          headers: { Accept: 'application/octet-stream' },
        })
        if (![301, 302, 303, 307, 308].includes(response.status)) {
          if (!response.ok) throw new Error(`更新服务器返回 HTTP ${response.status}。`)
          return response
        }
        const location = response.headers.get('location')
        if (!location) throw new Error('更新服务器返回了无目标重定向。')
        current = assertUpdateUrl(new URL(location, current).href).href
        await response.body?.cancel()
      } finally {
        clearTimeout(timer)
        outerSignal?.removeEventListener('abort', abort)
      }
    }
    throw new Error('更新下载重定向次数过多。')
  }

  private async readLimitedText(response: Awaited<ReturnType<typeof net.fetch>>, limit: number): Promise<string> {
    if (!response.body) throw new Error('更新服务器返回了空响应。')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw new Error('更新清单过大。')
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  }

  private async downloadResponse(
    response: Awaited<ReturnType<typeof net.fetch>>,
    manifest: UpdateManifest,
    signal: AbortSignal,
  ): Promise<void> {
    if (!response.body) throw new Error('更新服务器返回了空文件。')
    const reader = response.body.getReader()
    const output = createWriteStream(this.partialPath, { flags: 'wx' })
    const hash = createHash('sha256')
    let received = 0
    let lastProgress = 0
    const cancelRead = () => void reader.cancel()
    signal.addEventListener('abort', cancelRead, { once: true })
    try {
      for (;;) {
        if (signal.aborted) throw new Error('更新下载已取消。')
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > manifest.zipSize) throw new Error('更新文件超过清单声明的大小。')
        hash.update(value)
        if (!output.write(value)) await once(output, 'drain')
        const now = Date.now()
        if (now - lastProgress >= 250) {
          lastProgress = now
          this.setStatus('downloading', {
            availableVersion: manifest.version,
            releaseUrl: manifest.releaseUrl,
            progress: { receivedBytes: received, totalBytes: manifest.zipSize },
            message: '正在后台下载，可以继续使用。',
          })
        }
      }
      output.end()
      await finished(output)
      if (received !== manifest.zipSize) throw new Error('更新文件大小与清单不一致。')
      const digest = hash.digest('hex')
      if (digest !== manifest.sha256) throw new Error('更新文件 SHA-256 校验失败。')
      await rename(this.partialPath, this.zipPath)
    } catch (error) {
      output.destroy()
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      signal.removeEventListener('abort', cancelRead)
    }
  }

  private async extractZip(): Promise<void> {
    await mkdir(this.extractPath, { recursive: true })
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        this.helperPath,
        '-Mode',
        'Extract',
        '-ZipPath',
        this.zipPath,
        '-StagingPath',
        this.extractPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    )
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 16_000) stderr += chunk
    })
    const [code] = (await once(child, 'close')) as [number | null]
    if (code !== 0) throw new Error(`解压更新失败${stderr ? `：${stderr.trim()}` : '。'}`)
  }

  private async verifyExtractedTree(expectedEntries: PortableZipInspection['entries'], root: string): Promise<void> {
    const actualFiles: string[] = []
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        const info = await lstat(path)
        if (info.isSymbolicLink()) throw new Error('更新目录包含链接项。')
        if (info.isDirectory()) await walk(path)
        else if (info.isFile()) actualFiles.push(relative(root, path).split(sep).join('/'))
        else throw new Error('更新目录包含不支持的文件类型。')
      }
    }
    await walk(root)
    const expectedFiles = expectedEntries.filter((entry) => !entry.directory).map((entry) => entry.name).sort()
    actualFiles.sort()
    if (
      actualFiles.length !== expectedFiles.length ||
      actualFiles.some((name, index) => name !== expectedFiles[index])
    ) {
      throw new Error('解压后的更新文件清单与 ZIP 不一致。')
    }
    if (!(await pathExists(join(root, 'Parallax.exe'))) || !(await pathExists(join(root, 'resources', 'app.asar')))) {
      throw new Error('更新包缺少 Parallax 必需文件。')
    }
  }

  private async readReadyRecord(): Promise<ReadyRecord | null> {
    try {
      const record = JSON.parse(await readFile(this.readyPath, 'utf8')) as ReadyRecord
      const manifest = parseUpdateManifest(record.manifest)
      if (!Array.isArray(record.entries)) throw new Error('待安装更新无效。')
      return { manifest, entries: record.entries }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private async readApplyResult(): Promise<UpdateApplyResult | null> {
    try {
      return JSON.parse(await readFile(this.resultPath, 'utf8')) as UpdateApplyResult
    } catch {
      return null
    }
  }

  private async readLastCheck(): Promise<number> {
    try {
      const value = JSON.parse(await readFile(this.lastCheckPath, 'utf8')) as { checkedAt: number }
      return Number.isFinite(value.checkedAt) ? value.checkedAt : 0
    } catch {
      return 0
    }
  }
}
