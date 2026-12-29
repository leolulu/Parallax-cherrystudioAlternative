import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateManifest, UpdateApplyRequest, UpdateStatus } from '../shared/update'
import type * as UpdateManifestModule from './update-manifest'

const electron = vi.hoisted(() => ({ fetch: vi.fn(), quit: vi.fn() }))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => resolve('.cache/update-manager-test/app/Parallax.exe'),
    quit: electron.quit,
  },
  net: { fetch: electron.fetch },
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

afterEach(async () => {
  electron.fetch.mockReset()
  await rm(resolve('.cache/update-manager-test'), { recursive: true, force: true })
})

describe('UpdateManager background download', () => {
  it('consumes a successful update result once', async () => {
    const workRoot = resolve('.cache/update-manager-test/.app-update')
    const resultPath = resolve(workRoot, 'result.json')
    await mkdir(workRoot, { recursive: true })
    await writeFile(resultPath, JSON.stringify({ state: 'success', version: '0.5.0' }))
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('updated')
    await expect(stat(resultPath)).rejects.toThrow()
  })

  it('acknowledges a rolled-back launch without accepting the stale version', async () => {
    const workRoot = resolve('.cache/update-manager-test/.app-update')
    await mkdir(workRoot, { recursive: true })
    const request: UpdateApplyRequest = {
      appRoot: resolve('.cache/update-manager-test/app'),
      stagingPath: resolve(workRoot, 'staging'),
      backupPath: resolve('.cache/update-manager-test/.app-backup'),
      workRoot,
      processId: 123,
      expectedVersion: '0.5.1',
    }
    await writeFile(resolve(workRoot, 'apply-request.json'), JSON.stringify(request))
    await writeFile(
      resolve(workRoot, 'result.json'),
      JSON.stringify({ state: 'rolled-back', version: '0.5.1', message: '恢复旧版本' }),
    )
    const manager = new UpdateManager({ currentVersion: '0.5.0', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    expect(manager.getStatus()).toMatchObject({ state: 'rolled-back', availableVersion: '0.5.1' })
    await expect(stat(resolve(workRoot, 'apply-request.json'))).rejects.toThrow()
  })
  it('returns immediately after starting the download and exposes progress state', async () => {
    electron.fetch.mockResolvedValue(new Response(JSON.stringify(manifest), { status: 200 }))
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
