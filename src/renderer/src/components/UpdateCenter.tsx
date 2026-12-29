import { useEffect, useState, useSyncExternalStore } from 'react'
import { CheckCircle2, Download, ExternalLink, RefreshCw, RotateCcw } from 'lucide-react'
import type { UpdateStatus } from '../../../shared/update'
import { bridge, openExternal, runtime } from '../lib/platform'
import { flushPersistForUpdate } from '../store'
import { Button, Dialog, SettingRow } from './ui'

const SHOW_UPDATE_PROMPT = 'parallax:show-update-prompt'

let status: UpdateStatus | null = null
let requestGeneration = 0
let stopBridgeEvents: (() => void) | undefined
const listeners = new Set<() => void>()

function publish(next: UpdateStatus) {
  status = next
  listeners.forEach((listener) => listener())
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function reportError(prefix: string, error: unknown) {
  publish({
    state: 'error',
    currentVersion: status?.currentVersion ?? __APP_VERSION__,
    availableVersion: status?.availableVersion,
    releaseUrl: status?.releaseUrl,
    progress: status?.progress,
    message: `${prefix}：${errorMessage(error)}`,
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1 && bridge?.update) {
    const generation = ++requestGeneration
    stopBridgeEvents = bridge.update.onEvent(publish)
    void bridge.update.getStatus().then((next) => {
      if (generation === requestGeneration) publish(next)
    }).catch((error: unknown) => {
      if (generation === requestGeneration) reportError('获取更新状态失败', error)
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      requestGeneration += 1
      stopBridgeEvents?.()
      stopBridgeEvents = undefined
    }
  }
}

function snapshot(): UpdateStatus | null {
  return bridge?.update ? status : null
}

function emptySnapshot(): null {
  return null
}

/** The shared desktop update state, or null in browser previews. */
export function useUpdateStatus(): UpdateStatus | null {
  return useSyncExternalStore(subscribe, snapshot, emptySnapshot)
}

async function runUpdate(action: 'check' | 'download' | 'apply'): Promise<void> {
  const update = bridge?.update
  if (!update) return
  const prefix = action === 'check' ? '检查更新失败' : action === 'download' ? '下载更新失败' : '应用更新失败'
  try {
    publish(await update[action]())
  } catch (error) {
    reportError(prefix, error)
  }
}

export function requestUpdatePrompt() {
  window.dispatchEvent(new Event(SHOW_UPDATE_PROMPT))
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function updateDescription(current: UpdateStatus): string {
  const version = current.availableVersion ? ` ${current.availableVersion}` : ''
  switch (current.state) {
    case 'idle': return '手动检查绿色便携版更新，下载完成后由你确认重启。'
    case 'checking': return '正在检查更新，请稍候…'
    case 'available': return `发现新版本${version}，可在后台下载，不影响当前对话。`
    case 'current': return '当前已是最新版本。'
    case 'downloading': return `正在下载新版本${version}。后台下载中，可以继续使用。`
    case 'ready': return `新版本${version}已下载并验证，重启后完成更新。`
    case 'applying': return '正在保存数据并应用更新，请稍候…'
    case 'updated': return current.message ?? `已更新到版本${version || ` ${current.currentVersion}`}。`
    case 'rolled-back': return current.message ?? '更新未能完成，已回滚到原版本，对话和设置保持不变。'
    case 'error': return current.message ?? '更新失败，请稍后重试。'
  }
}

function DownloadProgress({ current }: { current: UpdateStatus }) {
  const progress = current.progress
  if (!progress) return null
  const total = Math.max(0, progress.totalBytes)
  const received = Math.max(0, progress.receivedBytes)
  const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null
  return (
    <div className="border-t border-line px-4 py-3">
      <progress
        aria-label="更新下载进度"
        className="h-1.5 w-full accent-[var(--color-accent)]"
        value={percent ?? undefined}
        max={100}
      />
      <div className="mt-2 flex items-center justify-between gap-4 text-xs text-muted">
        <span>{formatBytes(received)}{total > 0 ? ` / ${formatBytes(total)}` : ''}</span>
        <span>{percent === null ? '正在获取大小…' : `${percent}%`}</span>
      </div>
    </div>
  )
}

export function AboutUpdatePanel() {
  const current = useUpdateStatus()
  const [pendingAction, setPendingAction] = useState<'check' | 'download' | null>(null)
  const busy = pendingAction !== null || current?.state === 'checking' || current?.state === 'applying'

  const check = async () => {
    setPendingAction('check')
    await runUpdate('check')
    setPendingAction(null)
  }
  const download = async () => {
    setPendingAction('download')
    await runUpdate('download')
    setPendingAction(null)
  }

  if (runtime !== 'desktop') {
    return (
      <div className="max-w-2xl rounded-xl border border-line bg-surface px-4">
        <SettingRow title="应用更新" description="自动更新仅在 Windows 桌面版可用。浏览器预览不提供下载与重启更新。">
          <Button disabled>仅桌面可用</Button>
        </SettingRow>
      </div>
    )
  }

  return (
    <section aria-label="应用更新" className="max-w-2xl overflow-hidden rounded-xl border border-line bg-surface">
      <div className="px-4">
        <SettingRow
          title="应用更新"
          description={current ? updateDescription(current) : '正在读取更新状态…'}
        >
          <div className="flex flex-wrap justify-end gap-2">
            {current?.state === 'available' ? (
              <Button variant="primary" disabled={busy} onClick={() => void download()}>
                <Download className="size-4" />{pendingAction === 'download' ? '正在开始…' : '开始更新'}
              </Button>
            ) : current?.state === 'ready' ? (
              <Button variant="primary" disabled={busy} onClick={requestUpdatePrompt}>
                <RotateCcw className="size-4" />重启并更新
              </Button>
            ) : (
              <Button disabled={busy || !current || current.state === 'downloading'} onClick={() => void check()}>
                <RefreshCw className={`size-4 ${current?.state === 'checking' ? 'animate-spin' : ''}`} />
                {current?.state === 'error' ? '重试检查' : '检查更新'}
              </Button>
            )}
            {current?.releaseUrl && (
              <Button onClick={() => openExternal(current.releaseUrl!)}>
                发布说明<ExternalLink className="size-3.5" />
              </Button>
            )}
          </div>
        </SettingRow>
        <div className="pb-3 text-xs text-muted">当前版本：{current?.currentVersion || __APP_VERSION__}</div>
      </div>
      {current?.state === 'downloading' && <DownloadProgress current={current} />}
      {(current?.state === 'updated' || current?.state === 'rolled-back') && (
        <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-sm text-muted">
          {current.state === 'updated' ? <CheckCircle2 className="size-4 text-accent" /> : <RotateCcw className="size-4" />}
          {current.state === 'updated' ? '更新已完成' : '已安全回滚'}
        </div>
      )}
    </section>
  )
}

export function UpdatePrompt() {
  const current = useUpdateStatus()
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)

  useEffect(() => {
    const show = () => setDismissedKey(null)
    window.addEventListener(SHOW_UPDATE_PROMPT, show)
    return () => window.removeEventListener(SHOW_UPDATE_PROMPT, show)
  }, [])

  const promptKey = current ? `${current.state}:${current.availableVersion ?? ''}:${current.message ?? ''}` : ''
  const prompted = current?.state === 'available' || current?.state === 'ready' || current?.state === 'applying' || current?.state === 'error'
  const open = prompted && (applying || dismissedKey !== promptKey)
  const close = () => {
    if (!applying && current?.state !== 'applying') setDismissedKey(promptKey)
  }

  const startDownload = () => {
    close()
    void runUpdate('download')
  }

  const apply = async () => {
    if (applying || !bridge?.update) return
    setApplying(true)
    try {
      await flushPersistForUpdate()
    } catch (error) {
      reportError('保存数据失败，未执行更新。请检查磁盘空间后重试', error)
      setApplying(false)
      return
    }
    await runUpdate('apply')
    setApplying(false)
  }

  const title = current?.state === 'available'
    ? '发现新版本'
    : current?.state === 'ready'
      ? '更新已就绪'
      : current?.state === 'applying' || applying
        ? '正在更新'
        : '更新失败'

  return (
    <Dialog open={open} onClose={close} title={title} className="max-w-md">
      <div className="space-y-4 p-5">
        <p className="text-sm leading-relaxed text-muted">
          {current?.state === 'available' && `Parallax ${current.availableVersion ?? ''} 可以下载。后台下载中，可以继续使用，不会打断当前聊天。`}
          {current?.state === 'ready' && `Parallax ${current.availableVersion ?? ''} 已下载并验证。点击“重启并更新”后，会先保存全部数据，再重启完成更新。`}
          {(current?.state === 'applying' || applying) && '正在保存数据并应用更新，请不要关闭应用。'}
          {current?.state === 'error' && (current.message ?? '更新失败，请稍后重试。')}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {current?.releaseUrl && current.state !== 'applying' && !applying && (
            <Button onClick={() => openExternal(current.releaseUrl!)}>
              发布说明<ExternalLink className="size-3.5" />
            </Button>
          )}
          {current?.state === 'available' && (
            <>
              <Button onClick={close}>稍后</Button>
              <Button variant="primary" onClick={startDownload}><Download className="size-4" />开始更新</Button>
            </>
          )}
          {current?.state === 'ready' && !applying && (
            <>
              <Button onClick={close}>稍后</Button>
              <Button variant="primary" onClick={() => void apply()}><RotateCcw className="size-4" />重启并更新</Button>
            </>
          )}
          {(current?.state === 'applying' || applying) && (
            <Button variant="primary" disabled><RefreshCw className="size-4 animate-spin" />正在重启并更新…</Button>
          )}
          {current?.state === 'error' && !applying && <Button onClick={close}>关闭</Button>}
        </div>
      </div>
    </Dialog>
  )
}
