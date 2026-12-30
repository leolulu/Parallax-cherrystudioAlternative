import { EventEmitter } from 'node:events'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UPDATE_MANIFEST_URL, type UpdateManifest, type UpdateApplyRequest, type UpdateStatus } from '../shared/update'
import type * as UpdateManifestModule from './update-manifest'

const electron = vi.hoisted(() => ({ request: vi.fn(), quit: vi.fn() }))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => resolve('.cache/update-manager-test/app/Parallax.exe'),
    quit: electron.quit,
  },
  net: { request: electron.request },
}))
vi.mock('./update-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof UpdateManifestModule>()
  return { ...actual, parseUpdateManifest: (value: unknown) => value as UpdateManifest }
})

import { UpdateManager } from './updater'

const manifest: UpdateManifest = {
  schemaVersion: 1,
  version: '0.5.1',
  zipName: 'Parallax-0.5.1-win-x64.zip',
  zipUrl: 'https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/download/v0.5.1/Parallax-0.5.1-win-x64.zip',
  zipSize: 1234,
  sha256: 'a'.repeat(64),
  releaseUrl: 'https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/tag/v0.5.1',
  publishedAt: '2026-12-29T12:00:00Z',
}

function createMockRequest() {
  return Object.assign(new EventEmitter(), {
    followRedirect: vi.fn(),
    abort: vi.fn(),
    end: vi.fn(),
  })
}

function createResponse(body: string, statusCode = 200) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers: {} })
}

function mockFinalResponse(body: string, statusCode = 200) {
  const request = createMockRequest()
  request.end.mockImplementation(() => {
    queueMicrotask(() => request.emit('response', createResponse(body, statusCode)))
  })
  electron.request.mockReturnValue(request)
  return request
}

afterEach(async () => {
  electron.request.mockReset()
  await rm(resolve('.cache/update-manager-test'), { recursive: true, force: true })
})

describe('UpdateManager background download', () => {
  it('retains a success result when the owning helper is unknown', async () => {
    const workRoot = resolve('.cache/update-manager-test/.app-update')
    const resultPath = resolve(workRoot, 'result.json')
    await mkdir(workRoot, { recursive: true })
    await writeFile(resultPath, JSON.stringify({ state: 'success', version: '0.5.0' }))
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('updated')
    await expect(stat(resultPath)).resolves.toBeDefined()
  })

  it('acknowledges a rolled-back launch without accepting the stale version', async () => {
    const workRoot = resolve('.cache/update-manager-test/.app-update')
    const request: UpdateApplyRequest = {
      appRoot: resolve('.cache/update-manager-test/app'),
      stagingPath: resolve(workRoot, 'staging'),
      backupPath: resolve('.cache/update-manager-test/.app-backup'),
      workRoot,
      processId: 123,
      expectedVersion: '0.5.1',
    }
    await mkdir(workRoot, { recursive: true })
    await writeFile(resolve(workRoot, 'apply-request.json'), JSON.stringify(request))
    await writeFile(
      resolve(workRoot, 'result.json'),
      JSON.stringify({ state: 'rolled-back', version: '0.5.1', message: '恢复旧版本', rollbackComplete: true }),
    )
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    expect(manager.getStatus()).toMatchObject({ state: 'rolled-back', availableVersion: '0.5.1' })
    await expect(stat(resolve(workRoot, 'apply-request.json'))).rejects.toThrow()
  })

  it('cleans the transaction directory after a failed download', async () => {
    const resourcesPath = resolve('.cache/update-manager-test/resources')
    await mkdir(resourcesPath, { recursive: true })
    await writeFile(resolve(resourcesPath, 'update-helper.ps1'), 'test helper')
    const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true })
    try {
      const manifestRequest = createMockRequest()
      manifestRequest.end.mockImplementation(() => {
        queueMicrotask(() => manifestRequest.emit('response', createResponse(JSON.stringify(manifest))))
      })
      const downloadRequest = createMockRequest()
      downloadRequest.end.mockImplementation(() => {
        queueMicrotask(() => downloadRequest.emit('response', createResponse('short')))
      })
      electron.request.mockReturnValueOnce(manifestRequest).mockReturnValueOnce(downloadRequest)
      const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })
      await manager.check()

      manager.download()

      await vi.waitFor(() => expect(manager.getStatus().state).toBe('error'))
      expect(manager.getStatus().message).toContain('文件大小')
      await expect(stat(resolve('.cache/update-manager-test/.app-update'))).rejects.toThrow()
    } finally {
      if (originalResourcesPath) Object.defineProperty(process, 'resourcesPath', originalResourcesPath)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
  })

  it('returns immediately after starting the download and exposes progress state', async () => {
    mockFinalResponse(JSON.stringify(manifest))
    const statuses: UpdateStatus[] = []
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: (status) => statuses.push(status) })
    const available = await manager.check()
    expect(available.state).toBe('available')

    const runDownload = vi.spyOn(
      manager as unknown as { runDownload: (value: UpdateManifest) => Promise<void> },
      'runDownload',
    ).mockResolvedValue(undefined)
    const status = manager.download()

    expect(status.state).toBe('downloading')
    expect(status.progress).toEqual({ receivedBytes: 0, totalBytes: manifest.zipSize })
    expect(runDownload).toHaveBeenCalledOnce()
    expect(statuses.at(-1)?.message).toBe('正在后台下载，可以继续使用。')
  })
})

describe('UpdateManager redirects', () => {
  it('follows the GitHub release-asset chain synchronously without net.fetch', async () => {
    const request = createMockRequest()
    const steps = [
      () =>
        request.emit(
          'redirect',
          302,
          'GET',
          'https://github.com/leolulu/Parallax-cherrystudioAlternative/releases/download/v0.5.1/update.json',
          {},
        ),
      () =>
        request.emit(
          'redirect',
          302,
          'GET',
          'https://release-assets.githubusercontent.com/github-production-release-asset/update.json',
          {},
        ),
      () => request.emit('response', createResponse(JSON.stringify(manifest))),
    ]
    let step = 0
    const advance = () => queueMicrotask(() => steps[step++]?.())
    request.end.mockImplementation(advance)
    request.followRedirect.mockImplementation(advance)
    electron.request.mockReturnValue(request)
    const manager = new UpdateManager({ currentVersion: '0.5.1', onStatus: () => undefined })

    const status = await manager.check()

    expect(status.state).toBe('current')
    expect(request.followRedirect).toHaveBeenCalledTimes(2)
    await expect(stat(resolve('.cache/update-manager-test/.app-update'))).rejects.toThrow()
    const lastCheck = JSON.parse(
      await readFile(resolve('.cache/update-manager-test/app/data/update-last-check.json'), 'utf8'),
    ) as { checkedAt: number }
    expect(lastCheck.checkedAt).toBeGreaterThan(0)
    expect(electron.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: UPDATE_MANIFEST_URL,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
      }),
    )
  })

  it('rejects a redirect to an untrusted host without following it', async () => {
    const request = createMockRequest()
    request.end.mockImplementation(() => {
      queueMicrotask(() => request.emit('redirect', 302, 'GET', 'https://example.com/update.json', {}))
    })
    electron.request.mockReturnValue(request)
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    const status = await manager.check()

    expect(status.state).toBe('error')
    expect(status.message).toContain('更新地址不受信任')
    expect(request.followRedirect).not.toHaveBeenCalled()
    expect(request.abort).toHaveBeenCalledOnce()
  })

  it('stops after five redirects', async () => {
    const request = createMockRequest()
    const redirect = () =>
      queueMicrotask(() =>
        request.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/update.json', {}),
      )
    request.end.mockImplementation(redirect)
    request.followRedirect.mockImplementation(redirect)
    electron.request.mockReturnValue(request)
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    const status = await manager.check()

    expect(status.state).toBe('error')
    expect(status.message).toContain('重定向次数过多')
    expect(request.followRedirect).toHaveBeenCalledTimes(5)
  })

  it('reports a non-success final HTTP response', async () => {
    mockFinalResponse('missing', 404)
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    const status = await manager.check()

    expect(status.state).toBe('error')
    expect(status.message).toContain('HTTP 404')
  })
})
