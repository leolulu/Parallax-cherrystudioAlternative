import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateApplyRequest, UpdateApplyResult } from '../shared/update'

const root = resolve('.cache/update-cleanup-test')
const appRoot = resolve(root, 'app')
const workRoot = resolve(root, '.app-update')
const backupPath = resolve(root, '.app-backup')
const resultPath = resolve(workRoot, 'result.json')
const requestPath = resolve(workRoot, 'apply-request.json')
const transactionId = '7bc6592e-51ca-4ef1-921b-42ecdd0750f8'
const originalParentPid = Object.getOwnPropertyDescriptor(process, 'ppid')

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: () => resolve('.cache/update-cleanup-test/app/Parallax.exe'),
    quit: vi.fn(),
  },
  net: { request: vi.fn() },
}))

import { UpdateManager } from './updater'

async function createWork(result?: UpdateApplyResult) {
  await mkdir(workRoot, { recursive: true })
  await writeFile(resolve(workRoot, 'update-helper.ps1'), 'test')
  if (result) await writeFile(resultPath, JSON.stringify(result))
}

async function createBackup(marker: string | null) {
  await mkdir(backupPath, { recursive: true })
  if (marker !== null) await writeFile(resolve(backupPath, '.parallax-update-backup'), marker)
  await writeFile(resolve(backupPath, 'old-file'), 'old')
}

async function createCommit() {
  await writeFile(
    resolve(workRoot, 'success-committed.json'),
    JSON.stringify({ version: '0.5.4', transactionId, helperPid: 4567 }),
  )
}

async function createCurrentApp() {
  await mkdir(resolve(appRoot, 'resources'), { recursive: true })
  await mkdir(resolve(appRoot, 'data'), { recursive: true })
  await writeFile(resolve(appRoot, 'Parallax.exe'), 'test')
  await writeFile(resolve(appRoot, 'resources/app.asar'), 'test')
}

function mockHelper(exited: boolean) {
  return vi.spyOn(process, 'kill').mockImplementation(() => {
    if (exited) throw Object.assign(new Error('Process exited'), { code: 'ESRCH' })
    return true
  })
}

function setParentPid(pid: number) {
  Object.defineProperty(process, 'ppid', { value: pid, configurable: true })
}

async function expectRecoveryLocked(manager: UpdateManager) {
  const status = manager.getStatus()
  expect(status.state).toBe('error')
  expect(await manager.check()).toEqual(status)
  expect(manager.download()).toEqual(status)
}

function applyRequest(withTransaction = true): UpdateApplyRequest {
  return {
    appRoot,
    stagingPath: resolve(workRoot, 'staging'),
    backupPath,
    workRoot,
    processId: 123,
    expectedVersion: '0.5.4',
    transactionId: withTransaction ? transactionId : undefined,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalParentPid) Object.defineProperty(process, 'ppid', originalParentPid)
  await rm(root, { recursive: true, force: true })
})

describe('UpdateManager final artifact cleanup', () => {
  it('removes a matching work directory and backup only after the helper exits', async () => {
    const result: UpdateApplyResult = {
      state: 'success',
      version: '0.5.4',
      transactionId,
      helperPid: 4567,
    }
    await createWork(result)
    await createCommit()
    await createBackup(transactionId)
    const kill = mockHelper(true)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.initialize()

    await vi.waitFor(async () => {
      await expect(stat(workRoot)).rejects.toThrow()
      await expect(stat(backupPath)).rejects.toThrow()
    })
    expect(manager.getStatus().state).toBe('updated')
    expect(kill).toHaveBeenCalledWith(4567, 0)
  })

  it('leaves the success result and backup untouched while the helper is alive', async () => {
    vi.useFakeTimers()
    await createWork({ state: 'success', version: '0.5.4', transactionId, helperPid: 4567 })
    await createBackup(transactionId)
    mockHelper(false)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.initialize()
    await vi.advanceTimersByTimeAsync(5000)

    await expect(stat(resultPath)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
    vi.clearAllTimers()
  })

  it('cleans a complete rollback without deleting any backup directory', async () => {
    await createWork({ state: 'rolled-back', version: '0.5.4', rollbackComplete: true, transactionId })
    await writeFile(resolve(workRoot, 'ready.json'), '{ invalid and must not be restored')
    await createBackup('another-transaction')
    const manager = new UpdateManager({ currentVersion: '0.5.3', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('rolled-back')
    await expect(stat(workRoot)).rejects.toThrow()
    await expect(stat(resolve(backupPath, 'old-file'))).resolves.toBeDefined()
  })

  it('preserves all artifacts when rollback is incomplete', async () => {
    await createWork({ state: 'rolled-back', version: '0.5.4', rollbackComplete: false, transactionId })
    await writeFile(requestPath, JSON.stringify(applyRequest()))
    await createBackup(transactionId)
    const manager = new UpdateManager({ currentVersion: '0.5.3', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('error')
    expect(manager.getStatus().message).toContain('已保留更新备份')
    await expectRecoveryLocked(manager)
    await expect(stat(resultPath)).resolves.toBeDefined()
    await expect(stat(requestPath)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  })

  it('refuses to remove a backup from another transaction', async () => {
    const result: UpdateApplyResult = {
      state: 'success',
      version: '0.5.4',
      transactionId,
      helperPid: 4567,
    }
    await createWork(result)
    await createCommit()
    await createBackup('another-transaction')
    mockHelper(true)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })
    await manager.initialize()

    // Invoke the private finalizer deterministically while the public recovery path is also active.
    const internals = manager as unknown as {
      finalizeSuccessfulUpdate: (value: UpdateApplyResult) => Promise<void>
    }
    await expect(internals.finalizeSuccessfulUpdate(result)).rejects.toThrow('事务不匹配')
    await expect(stat(workRoot)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  })

  it('preserves malformed result files instead of treating them as absent', async () => {
    await mkdir(workRoot, { recursive: true })
    await writeFile(resultPath, '{ malformed')
    await createBackup(transactionId)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('error')
    await expectRecoveryLocked(manager)
    await expect(stat(resultPath)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  })

  it('treats a legacy rollback result without explicit completion as recovery-required', async () => {
    await createWork({ state: 'rolled-back', version: '0.5.4' })
    await createBackup('')
    const manager = new UpdateManager({ currentVersion: '0.5.3', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().message).toContain('已保留更新备份')
    await expectRecoveryLocked(manager)
    await expect(stat(resultPath)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  })

  it('rejects cleanup if the result changed to rollback after the helper exited', async () => {
    const result: UpdateApplyResult = {
      state: 'success',
      version: '0.5.4',
      transactionId,
      helperPid: 4567,
    }
    await createWork({ state: 'rolled-back', version: '0.5.4', rollbackComplete: false, transactionId })
    await createCommit()
    await createBackup(transactionId)
    mockHelper(true)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })
    const internals = manager as unknown as {
      finalizeSuccessfulUpdate: (value: UpdateApplyResult) => Promise<void>
    }

    await expect(internals.finalizeSuccessfulUpdate(result)).rejects.toThrow('发生变化')
    await expect(stat(workRoot)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  })

  it('preserves artifacts when the helper exited without a commit marker', async () => {
    const result: UpdateApplyResult = {
      state: 'success',
      version: '0.5.4',
      transactionId,
      helperPid: 4567,
    }
    await createWork(result)
    await createBackup(transactionId)
    mockHelper(true)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })
    const internals = manager as unknown as {
      finalizeSuccessfulUpdate: (value: UpdateApplyResult) => Promise<void>
    }

    const finalization = internals.finalizeSuccessfulUpdate(result)
    await expect(finalization).rejects.toThrow('超时')
    await expect(stat(workRoot)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
  }, 10_000)

  it('blocks checking and downloading while final cleanup owns the work directory', async () => {
    vi.useFakeTimers()
    await createWork({ state: 'success', version: '0.5.4', transactionId, helperPid: 4567 })
    await createBackup(transactionId)
    mockHelper(false)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })
    await manager.initialize()

    expect((await manager.check()).state).toBe('updated')
    expect(manager.download().state).toBe('updated')
    await expect(stat(resultPath)).resolves.toBeDefined()
    await expect(stat(backupPath)).resolves.toBeDefined()
    vi.clearAllTimers()
  })

  it('cleans an aborted download left without update or backup state', async () => {
    vi.useFakeTimers()
    await mkdir(workRoot, { recursive: true })
    await writeFile(resolve(workRoot, 'update.zip.part'), 'partial')
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.initialize()

    expect(manager.getStatus().state).toBe('idle')
    await expect(stat(workRoot)).rejects.toThrow()
    vi.clearAllTimers()
  })

  it('cannot overwrite an incomplete rollback with a success acknowledgement', async () => {
    await createWork({ state: 'rolled-back', version: '0.5.4', rollbackComplete: false, transactionId })
    await writeFile(requestPath, JSON.stringify(applyRequest()))
    await createBackup(transactionId)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    expect(manager.getStatus().state).toBe('error')
    const stored = JSON.parse(await readFile(resultPath, 'utf8')) as UpdateApplyResult
    expect(stored.state).toBe('rolled-back')
    expect(stored.rollbackComplete).toBe(false)
    await expect(stat(requestPath)).resolves.toBeDefined()
  })

  it('requires the data-handoff marker before acknowledging a new transaction', async () => {
    await createWork()
    await writeFile(requestPath, JSON.stringify(applyRequest()))
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    expect(manager.getStatus().state).toBe('error')
    expect(manager.getStatus().message).toContain('ENOENT')
    await expectRecoveryLocked(manager)
    await expect(stat(requestPath)).resolves.toBeDefined()
    await expect(stat(resultPath)).rejects.toThrow()
  })

  it('acknowledges a ready transaction and cleans it after its parent helper exits', async () => {
    setParentPid(4567)
    mockHelper(true)
    await createWork()
    await createCommit()
    await createBackup(transactionId)
    await writeFile(requestPath, JSON.stringify(applyRequest()))
    await writeFile(
      resolve(workRoot, 'launchable.json'),
      JSON.stringify({ transactionId, version: '0.5.4' }),
    )
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    await vi.waitFor(async () => {
      await expect(stat(workRoot)).rejects.toThrow()
      await expect(stat(backupPath)).rejects.toThrow()
    })
    expect(manager.getStatus().state).toBe('updated')
  })

  it('cleans artifacts produced by the legacy helper after validating data handoff', async () => {
    setParentPid(4567)
    mockHelper(true)
    await createWork()
    await createCurrentApp()
    await createBackup('')
    await writeFile(requestPath, JSON.stringify(applyRequest(false)))
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })

    await manager.acknowledgeSuccessfulLaunch()

    await vi.waitFor(async () => {
      await expect(stat(workRoot)).rejects.toThrow()
      await expect(stat(backupPath)).rejects.toThrow()
    })
    expect(manager.getStatus().state).toBe('updated')
  })

  it('preserves a legacy backup that still contains user data', async () => {
    const result: UpdateApplyResult = { state: 'success', version: '0.5.4', helperPid: 4567 }
    await createWork(result)
    await createCurrentApp()
    await createBackup('')
    await mkdir(resolve(backupPath, 'data'), { recursive: true })
    await writeFile(resolve(backupPath, 'data/user-data'), 'keep')
    mockHelper(true)
    const manager = new UpdateManager({ currentVersion: '0.5.4', onStatus: () => undefined })
    const internals = manager as unknown as {
      finalizeSuccessfulUpdate: (value: UpdateApplyResult) => Promise<void>
    }

    await expect(internals.finalizeSuccessfulUpdate(result)).rejects.toThrow('交接状态不完整')
    await expect(stat(resolve(backupPath, 'data/user-data'))).resolves.toBeDefined()
    await expect(stat(workRoot)).resolves.toBeDefined()
  })
})
