import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { Readable } from 'node:stream'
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
const HELPER_EXIT_TIMEOUT = 60_000
const COMMIT_WAIT_TIMEOUT = 5000
const BACKUP_MARKER = '.parallax-update-backup'

// Electron documents IncomingMessage as a Node Readable, but its declarations omit the stream methods.
type UpdateResponse = Electron.IncomingMessage & Readable

interface ReadyRecord {
  manifest: UpdateManifest
  entries: PortableZipInspection['entries']
  transactionId?: string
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
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2), 'utf8')
  await rename(temporary, path)
}

async function waitForPath(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await pathExists(path))) {
    if (Date.now() >= deadline) throw new Error(`等待更新状态文件超时：${path}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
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
  private readonly committedPath: string
  private readonly lastCheckPath: string
  private status: UpdateStatus
  private candidate: UpdateManifest | null = null
  private readyRecord: ReadyRecord | null = null
  private downloading = false
  private applying = false
  private finalizingUpdate = false
  private finalizationPromise: Promise<void> | null = null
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
    this.committedPath = join(this.workRoot, 'success-committed.json')
    this.lastCheckPath = join(this.appRoot, 'data', 'update-last-check.json')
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
    try {
      const result = await this.readApplyResult()
      if (result?.state === 'success') {
        if (result.version !== this.currentVersion) {
          throw new Error('更新成功结果与当前版本不一致，已保留恢复文件。')
        }
        this.setStatus('updated', { availableVersion: result.version, message: result.message })
        this.finalizingUpdate = true
        if (result.helperPid) this.beginSuccessfulFinalization(result)
        return
      }
      if (result?.state === 'rolled-back') {
        if (result.rollbackComplete !== true) {
          this.setRollbackIncompleteStatus(result)
          return
        }
        this.setStatus('rolled-back', { availableVersion: result.version, message: result.message })
        await this.finalizeRolledBackUpdate()
        return
      }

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
        return
      }

      if (await pathExists(this.requestPath)) {
        this.setStatus('applying', { message: '正在完成更新。' })
        return
      }
      if (await pathExists(this.backupPath)) {
        throw new Error('更新备份缺少可验证的完成状态，已保留全部恢复文件。')
      }
      await rm(this.workRoot, { recursive: true, force: true })
    } catch (error) {
      this.finalizingUpdate = true
      this.setStatus('error', { message: `恢复更新状态失败：${errorMessage(error)}` })
      return
    }

    const lastCheck = await this.readLastCheck()
    if (Date.now() - lastCheck < AUTO_CHECK_INTERVAL) return
    setTimeout(() => {
      if (this.status.state === 'idle') void this.check()
    }, 5000)
  }

  private setRollbackIncompleteStatus(result: UpdateApplyResult): void {
    this.finalizingUpdate = true
    this.setStatus('error', {
      availableVersion: result.version,
      message: `回滚未完整完成，已保留更新备份：${result.message ?? '请保留当前目录并报告问题。'}`,
    })
  }

  private beginSuccessfulFinalization(result: UpdateApplyResult): void {
    if (this.finalizationPromise) return
    this.finalizingUpdate = true
    const promise = this.finalizeSuccessfulUpdate(result)
    this.finalizationPromise = promise
    void promise
      .catch(() => undefined)
      .finally(() => {
        this.finalizationPromise = null
      })
  }

  private async assertCurrentSuccess(result: UpdateApplyResult): Promise<void> {
    const currentResult = await this.readApplyResult()
    if (
      currentResult?.state !== 'success' ||
      currentResult.version !== result.version ||
      currentResult.transactionId !== result.transactionId ||
      currentResult.helperPid !== result.helperPid
    ) {
      throw new Error('更新结果在辅助进程退出后发生变化，已停止清理。')
    }
  }

  private async finalizeSuccessfulUpdate(result: UpdateApplyResult): Promise<void> {
    if (!result.helperPid) return
    const deadline = Date.now() + HELPER_EXIT_TIMEOUT
    while (true) {
      try {
        process.kill(result.helperPid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') break
        throw error
      }
      if (Date.now() >= deadline) throw new Error('等待更新辅助进程退出超时。')
      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    if (!(await pathExists(this.workRoot)) && !(await pathExists(this.backupPath))) {
      this.finalizingUpdate = false
      return
    }
    if (!result.transactionId) {
      await this.assertCurrentSuccess(result)
      if (
        !(await pathExists(join(this.appRoot, 'Parallax.exe'))) ||
        !(await pathExists(join(this.appRoot, 'resources', 'app.asar'))) ||
        !(await pathExists(join(this.appRoot, 'data'))) ||
        (await pathExists(join(this.backupPath, 'data')))
      ) {
        throw new Error('旧版更新后的程序或数据交接状态不完整，已停止清理。')
      }
      await writeJsonAtomic(this.committedPath, {
        legacy: true,
        version: result.version,
        helperPid: result.helperPid,
      })
    }
    await waitForPath(this.committedPath, COMMIT_WAIT_TIMEOUT)
    await this.assertCurrentSuccess(result)
    const committed = JSON.parse(await readFile(this.committedPath, 'utf8')) as {
      version?: string
      transactionId?: string
      helperPid?: number
      legacy?: boolean
    }
    if (
      committed.version !== result.version ||
      committed.helperPid !== result.helperPid ||
      (result.transactionId ? committed.transactionId !== result.transactionId : committed.legacy !== true)
    ) {
      throw new Error('更新提交标记与本次事务不匹配，已停止清理。')
    }

    if (await pathExists(this.backupPath)) {
      const markerPath = join(this.backupPath, BACKUP_MARKER)
      const marker = (await readFile(markerPath, 'utf8')).trim()
      if (result.transactionId ? marker !== result.transactionId : marker !== '') {
        throw new Error('更新备份与本次事务不匹配，已停止清理。')
      }
      await rm(this.backupPath, { recursive: true, force: true })
    }
    this.readyRecord = null
    this.candidate = null
    await rm(this.workRoot, { recursive: true, force: true })
    this.finalizingUpdate = false
  }

  private async finalizeRolledBackUpdate(): Promise<void> {
    this.readyRecord = null
    this.candidate = null
    await rm(this.readyPath, { force: true })
    await rm(this.stagingPath, { recursive: true, force: true })
    await rm(this.requestPath, { force: true })
    await rm(this.resultPath, { force: true })
    await rm(this.workRoot, { recursive: true, force: true })
  }

  async acknowledgeSuccessfulLaunch(): Promise<void> {
    if (!app.isPackaged || process.platform !== 'win32') return
    try {
      const existingResult = await this.readApplyResult()
      if (existingResult?.state === 'rolled-back') {
        if (existingResult.rollbackComplete !== true) {
          this.setRollbackIncompleteStatus(existingResult)
          return
        }
        this.setStatus('rolled-back', {
          availableVersion: existingResult.version,
          message: existingResult.message,
        })
        await this.finalizeRolledBackUpdate()
        return
      }

      if (!(await pathExists(this.requestPath))) return
      const request = JSON.parse(await readFile(this.requestPath, 'utf8')) as UpdateApplyRequest
      if (request.expectedVersion !== this.currentVersion) {
        throw new Error(`更新版本不匹配：期望 ${request.expectedVersion}，实际 ${this.currentVersion}`)
      }
      if (request.transactionId) {
        const launchable = JSON.parse(await readFile(join(this.workRoot, 'launchable.json'), 'utf8')) as {
          transactionId?: string
          version?: string
        }
        if (launchable.transactionId !== request.transactionId || launchable.version !== this.currentVersion) {
          throw new Error('更新尚未完成数据交接，已拒绝确认启动。')
        }
      }
      const result: UpdateApplyResult = {
        state: 'success',
        version: this.currentVersion,
        transactionId: request.transactionId,
        helperPid: process.ppid,
      }
      await writeJsonAtomic(this.resultPath, result)
      await rm(this.requestPath, { force: true })
      this.setStatus('updated', { availableVersion: this.currentVersion })
      this.beginSuccessfulFinalization(result)
    } catch (error) {
      this.finalizingUpdate = true
      this.setStatus('error', { message: `确认更新结果失败：${errorMessage(error)}` })
    }
  }

  async check(): Promise<UpdateStatus> {
    if (!app.isPackaged || process.platform !== 'win32') {
      return this.setStatus('error', { message: '自动更新仅在 Windows 桌面版中可用。' })
    }
    if (
      this.downloading ||
      this.applying ||
      this.finalizingUpdate ||
      this.status.state === 'ready' ||
      this.status.state === 'applying'
    ) {
      return this.status
    }
    this.setStatus('checking')
    try {
      const response = await this.fetchResource(UPDATE_MANIFEST_URL, 15_000)
      const text = await this.readLimitedText(response, MAX_MANIFEST_BYTES)
      const manifest = parseUpdateManifest(JSON.parse(text))
      await mkdir(dirname(this.lastCheckPath), { recursive: true })
      await writeFile(this.lastCheckPath, JSON.stringify({ checkedAt: Date.now() }), 'utf8')
      if (!isNewerVersion(manifest.version, this.currentVersion)) {
        this.candidate = null
        return this.setStatus('current', { message: '当前已是最新版本。' })
      }
      this.candidate = manifest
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
    if (this.downloading || this.applying || this.finalizingUpdate) return this.status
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
    const transactionId = randomUUID()
    this.downloadController = controller
    try {
      await mkdir(this.workRoot, { recursive: true })
      await rm(join(this.workRoot, 'launchable.json'), { force: true })
      await rm(this.committedPath, { force: true })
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
      const ready: ReadyRecord = { manifest, entries: inspection.entries, transactionId }
      await writeFile(this.readyPath, JSON.stringify(ready, null, 2), 'utf8')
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
      this.readyRecord = null
      this.candidate = null
      await rm(this.workRoot, { recursive: true, force: true }).catch(() => undefined)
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
        throw new Error('备份目录已存在，已停止更新并保留该目录。')
      }
      await rm(this.resultPath, { force: true })
      await rm(this.committedPath, { force: true })
      await rm(join(this.workRoot, 'launchable.json'), { force: true })
      await copyFile(join(process.resourcesPath, 'update-helper.ps1'), this.helperPath)
      const request: UpdateApplyRequest = {
        appRoot: this.appRoot,
        stagingPath: this.stagingPath,
        backupPath: this.backupPath,
        workRoot: this.workRoot,
        processId: process.pid,
        expectedVersion: this.readyRecord.manifest.version,
        transactionId: this.readyRecord.transactionId ?? randomUUID(),
      }
      await writeJsonAtomic(this.requestPath, request)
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
      this.readyRecord = null
      this.candidate = null
      await rm(this.workRoot, { recursive: true, force: true }).catch(() => undefined)
      return this.setStatus('error', { message: `无法启动更新：${errorMessage(error)}` })
    }
  }

  shutdown(): void {
    if (!this.applying) this.downloadController?.abort()
  }

  private async fetchResource(url: string, timeoutMs: number, outerSignal?: AbortSignal): Promise<UpdateResponse> {
    const initialUrl = assertUpdateUrl(url).href
    return new Promise((resolve, reject) => {
      let currentUrl = initialUrl
      let redirects = 0
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const request = net.request({
        url: initialUrl,
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        bypassCustomProtocolHandlers: true,
        headers: { Accept: 'application/octet-stream' },
      })
      const cleanup = () => {
        clearTimeout(timer)
        outerSignal?.removeEventListener('abort', abort)
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        request.abort()
        reject(error)
      }
      const abort = () => fail(new Error('更新请求已取消。'))

      // Electron net.fetch cancels manual redirects instead of returning the 3xx response.
      // ClientRequest exposes the redirect event, allowing each target to be checked synchronously.
      request.on('redirect', (_statusCode, _method, redirectUrl) => {
        try {
          if (redirects >= 5) throw new Error('更新下载重定向次数过多。')
          currentUrl = assertUpdateUrl(new URL(redirectUrl, currentUrl).href).href
          redirects += 1
          request.followRedirect()
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        }
      })
      request.once('error', fail)
      request.once('response', (response) => {
        const stream = response as UpdateResponse
        if (settled) {
          stream.destroy()
          return
        }
        settled = true
        cleanup()
        if (stream.statusCode < 200 || stream.statusCode >= 300) {
          stream.destroy()
          reject(new Error(`更新服务器返回 HTTP ${stream.statusCode}。`))
          return
        }
        resolve(stream)
      })

      if (outerSignal?.aborted) {
        abort()
        return
      }
      outerSignal?.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => fail(new Error('更新请求超时。')), timeoutMs)
      request.end()
    })
  }

  private async readLimitedText(response: UpdateResponse, limit: number): Promise<string> {
    const decoder = new TextDecoder()
    let text = ''
    let bytes = 0
    for await (const chunk of response) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += value.byteLength
      if (bytes > limit) {
        response.destroy()
        throw new Error('更新清单过大。')
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  }

  private async downloadResponse(
    response: UpdateResponse,
    manifest: UpdateManifest,
    signal: AbortSignal,
  ): Promise<void> {
    const output = createWriteStream(this.partialPath, { flags: 'wx' })
    const hash = createHash('sha256')
    let received = 0
    let lastProgress = 0
    const cancelRead = () => response.destroy()
    signal.addEventListener('abort', cancelRead, { once: true })
    try {
      for await (const chunk of response) {
        if (signal.aborted) throw new Error('更新下载已取消。')
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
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
      response.destroy()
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
      const result = JSON.parse(await readFile(this.resultPath, 'utf8')) as UpdateApplyResult
      if (
        (result.state !== 'success' && result.state !== 'rolled-back') ||
        typeof result.version !== 'string' ||
        (result.transactionId !== undefined && typeof result.transactionId !== 'string') ||
        (result.rollbackComplete !== undefined && typeof result.rollbackComplete !== 'boolean') ||
        (result.helperPid !== undefined && (!Number.isInteger(result.helperPid) || result.helperPid <= 0))
      ) {
        throw new Error('更新结果格式无效。')
      }
      return result
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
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
