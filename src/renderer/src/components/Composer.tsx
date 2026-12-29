import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, FileText, LoaderCircle, Paperclip, Square, X } from 'lucide-react'
import { readAttachments } from '../lib/attachments'
import { sendPrompt, stop } from '../lib/engine'
import type { Attachment, ProviderConfig, Session } from '../lib/types'
import { modelLabel, useActiveSessionIds, useFeatures, useStore } from '../store'
import { Dot, IconButton, cn } from './ui'

function paneLabel(session: Session, providers: ProviderConfig[]): string {
  const participant = session.participants[0]
  if (!participant) return '未选择模型'
  return modelLabel(providers.find((p) => p.id === participant.providerId), participant.modelId)
}

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function Composer() {
  const panes = useActiveSessionIds()
  const focusedPane = useStore((s) => s.focusedPane)
  const sessions = useStore((s) => s.sessions)
  const providers = useStore((s) => s.providers)
  const running = useStore((s) => s.running)
  const sendOnEnter = useStore((s) => s.settings.sendOnEnter)
  const toggleTarget = useStore((s) => s.toggleTarget)
  const features = useFeatures()
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [reading, setReading] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const multi = panes.length > 1
  const broadcasting = multi && features.broadcast
  const focused = focusedPane && panes.includes(focusedPane) ? focusedPane : panes[0]
  const targets = broadcasting ? panes.filter((id) => !sessions[id]?.broadcastExcluded) : focused ? [focused] : []
  const busy = targets.filter((id) => running[id])
  const blocked = targets.some((id) => !sessions[id]?.participants.length) ? '请为每个接收消息的分栏选择模型，或排除该分栏。' : null
  const hasContent = text.trim().length > 0 || attachments.length > 0
  const canSend = hasContent && targets.length > 0 && busy.length === 0 && !blocked && !reading

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`
    el.style.overflowY = el.scrollHeight > 260 ? 'auto' : 'hidden'
  }, [text])

  useLayoutEffect(() => {
    input.current?.focus()
  }, [focused])

  const addFiles = async (files: File[]) => {
    if (!files.length || reading) return
    setReading(true)
    setAttachmentError(null)
    try {
      const parsed = await readAttachments(files)
      const combined = [...attachments, ...parsed]
      if (combined.length > 12 || combined.reduce((n, a) => n + a.size, 0) > 40 * 1024 * 1024) {
        throw new Error('附件总数不能超过 12 个，总大小不能超过 40 MB。')
      }
      setAttachments(combined)
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : String(err))
    } finally {
      setReading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const send = () => {
    if (!canSend) return
    sendPrompt(text, targets, attachments)
    setText('')
    setAttachments([])
    setAttachmentError(null)
  }

  const receivingSession = targets.length === 1 ? sessions[targets[0]] : undefined
  const placeholder = targets.length > 1 ? `同时向 ${targets.length} 个独立模型发送消息` : receivingSession ? `给 ${paneLabel(receivingSession, providers)} 发消息` : '发送消息'

  return (
    <div className={cn('shrink-0 px-4 pb-4 pt-2', multi ? 'w-full' : 'mx-auto w-full max-w-3xl')}>
      {broadcasting && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">同时发送至</span>
          {panes.map((id) => {
            const session = sessions[id]
            if (!session) return null
            const on = !session.broadcastExcluded
            return (
              <button
                key={id}
                type="button"
                onClick={() => toggleTarget(id)}
                className={cn('flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 transition-colors', on ? 'border-accent/50 bg-accent-soft text-fg' : 'border-line text-subtle line-through')}
              >
                <Dot color={session.participants[0]?.color ?? '#8f8f8f'} />
                {paneLabel(session, providers)}
              </button>
            )
          })}
        </div>
      )}
      <div className="rounded-3xl border border-line bg-surface p-2 shadow-sm focus-within:border-subtle">
        {attachments.length > 0 && (
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto px-2 pb-2 pt-1">
            {attachments.map((attachment) => (
              <div key={attachment.id} className="group relative flex max-w-56 items-center gap-2 rounded-xl border border-line bg-sidebar p-2 text-xs">
                {attachment.kind === 'image' ? (
                  <img src={attachment.dataUrl} alt={attachment.name} className="size-10 rounded-lg object-cover" />
                ) : (
                  <span className="flex size-10 items-center justify-center rounded-lg bg-hover text-muted"><FileText className="size-4" /></span>
                )}
                <span className="min-w-0">
                  <span className="block truncate font-medium">{attachment.name}</span>
                  <span className="text-subtle">{fileSize(attachment.size)}</span>
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${attachment.name}`}
                  onClick={() => setAttachments((current) => current.filter((a) => a.id !== attachment.id))}
                  className="absolute -right-1.5 -top-1.5 hidden size-5 items-center justify-center rounded-full border border-line bg-surface text-muted shadow-sm group-hover:flex hover:text-fg"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachmentError && <p role="alert" className="mx-2 mb-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{attachmentError}</p>}
        <textarea
          ref={input}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files)
            if (files.length) {
              e.preventDefault()
              void addFiles(files)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && busy.length) {
              busy.forEach(stop)
              return
            }
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            if (e.ctrlKey || e.metaKey || (sendOnEnter && !e.shiftKey)) {
              e.preventDefault()
              send()
            }
          }}
          className="block max-h-[260px] w-full resize-none bg-transparent px-3 py-2 text-[15px] leading-relaxed outline-none placeholder:text-subtle"
        />
        <div className="flex items-center justify-between gap-2 pl-1">
          <div className="flex min-w-0 items-center gap-1">
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.txt,.md,.json,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.h,.cs,.go,.rs,.rb,.php,.sh,.ps1,.sql,.yaml,.yml,.xml,.html,.css,.csv,.log"
              onChange={(e) => void addFiles(Array.from(e.target.files ?? []))}
            />
            <IconButton label="添加图片、PDF、DOCX、文本或代码附件" onClick={() => fileInput.current?.click()} disabled={reading}>
              {reading ? <LoaderCircle className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
            </IconButton>
            <span className="truncate text-xs text-subtle">
              {blocked ?? (reading ? '正在本地读取附件…' : busy.length ? '正在生成…按 Esc 停止' : '粘贴截图或添加附件 · Enter 发送')}
            </span>
          </div>
          {busy.length > 0 ? (
            <button type="button" aria-label="停止生成" title="停止（Esc）" onClick={() => busy.forEach(stop)} className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-fg text-app hover:opacity-80">
              <Square className="size-3 fill-current" />
            </button>
          ) : (
            <button type="button" aria-label="发送" disabled={!canSend} onClick={send} className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-fg text-app transition-opacity hover:opacity-80 disabled:opacity-25">
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
