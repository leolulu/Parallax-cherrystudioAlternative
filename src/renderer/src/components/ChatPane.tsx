import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Columns3, Ellipsis, FileText, Pencil, Radio, Trash2, X } from 'lucide-react'
import { startDemo, stop } from '../lib/engine'
import type { Conversation, Effort, Session } from '../lib/types'
import { modelLabel, providerReady, useFeatures, useStore } from '../store'
import { MessageView } from './MessageView'
import { ModelPicker } from './ModelPicker'
import { Button, Dialog, Dot, IconButton, Logo, MenuItem, Popover, cn, inputClass } from './ui'

function ModelButton({ session }: { session: Session }) {
  const setChatModel = useStore((s) => s.setChatModel)
  const participant = session.participants[0]
  const provider = useStore((s) => s.providers.find((p) => p.id === participant?.providerId))
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <button type="button" title="选择模型" onClick={(e) => setAnchor(e.currentTarget)} className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[15px] font-semibold hover:bg-hover">
        {participant ? (
          <>
            <Dot color={participant.color} />
            <span className="truncate">{modelLabel(provider, participant.modelId)}</span>
          </>
        ) : (
          <span className="text-muted">选择模型</span>
        )}
        <ChevronDown className="size-4 shrink-0 text-subtle" />
      </button>
      <ModelPicker
        anchor={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        selected={participant ? { providerId: participant.providerId, modelId: participant.modelId } : undefined}
        onSelect={(ref) => setChatModel(session.id, ref)}
      />
    </>
  )
}

function EffortSelect({ session }: { session: Session }) {
  const updateSession = useStore((s) => s.updateSession)
  const participant = session.participants[0]
  const provider = useStore((s) => s.providers.find((p) => p.id === participant?.providerId))
  if (!participant || !provider || provider.kind === 'demo') return null
  const options: Array<{ value: Effort; label: string }> =
    provider.kind === 'openai'
      ? [
          { value: '', label: '默认' },
          { value: 'none', label: '关闭' },
          { value: 'minimal', label: '最低' },
          { value: 'low', label: '低' },
          { value: 'medium', label: '中' },
          { value: 'high', label: '高' },
          { value: 'xhigh', label: '极高' },
        ]
      : [
          { value: '', label: '默认' },
          { value: 'low', label: '低' },
          { value: 'medium', label: '中' },
          { value: 'high', label: '高' },
          { value: 'xhigh', label: '极高' },
          { value: 'max', label: '最高' },
        ]
  return (
    <select
      aria-label={`${participant.name} 的推理强度`}
      title="仅为这个模型设置推理强度"
      value={participant.effort ?? ''}
      onChange={(e) => updateSession(session.id, { participants: [{ ...participant, effort: e.target.value as Effort }] })}
      className="h-8 w-[104px] shrink-0 truncate rounded-lg border border-transparent bg-transparent px-1 text-xs text-muted outline-none hover:border-line focus:border-line"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

function InstructionsDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const updateSession = useStore((s) => s.updateSession)
  const fallback = useStore((s) => s.settings.defaultSystemPrompt)
  const [value, setValue] = useState(session.systemPrompt ?? '')
  return (
    <Dialog open onClose={onClose} title="本栏提示词" className="max-w-xl">
      <div className="space-y-3 p-5">
        <p className="text-sm text-muted">仅随本栏的每次请求发送，其他模型不会收到。</p>
        <textarea
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={fallback || '例如：像耐心的导师一样回答，使用短段落。'}
          className={cn(inputClass, 'min-h-40 resize-y')}
        />
        {!value && fallback && <p className="text-xs text-subtle">留空则使用“设置 → 通用”中的默认提示词。</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={() => { updateSession(session.id, { systemPrompt: value.trim() || undefined }); onClose() }}>保存</Button>
        </div>
      </div>
    </Dialog>
  )
}

function PaneMenu({ session, conversation, onRename }: { session: Session; conversation: Conversation; onRename: () => void }) {
  const deleteConversation = useStore((s) => s.deleteConversation)
  const sessions = useStore((s) => s.sessions)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [instructions, setInstructions] = useState(false)
  const close = () => setAnchor(null)
  const messageCount = conversation.sessionIds.reduce((n, id) => n + (sessions[id]?.messages.length ?? 0), 0)
  return (
    <>
      <IconButton label="对话选项" onClick={(e) => setAnchor(e.currentTarget)}><Ellipsis className="size-4" /></IconButton>
      <Popover anchor={anchor} open={!!anchor} onClose={close} align="end" className="w-56">
        <MenuItem icon={<Pencil className="size-3.5" />} onClick={() => (close(), onRename())}>重命名对话</MenuItem>
        <MenuItem icon={<FileText className="size-3.5" />} onClick={() => (close(), setInstructions(true))}>
          本栏提示词{session.systemPrompt ? '（已设置）' : ''}
        </MenuItem>
        <MenuItem
          danger
          icon={<Trash2 className="size-3.5" />}
          onClick={() => {
            close()
            if (messageCount === 0 || window.confirm(`删除“${conversation.title}”及其所有模型的历史记录？`)) deleteConversation(conversation.id)
          }}
        >
          删除对话
        </MenuItem>
      </Popover>
      {instructions && <InstructionsDialog session={session} onClose={() => setInstructions(false)} />}
    </>
  )
}

function EmptyState({ compact }: { compact: boolean }) {
  const openSettings = useStore((s) => s.openSettings)
  const hasRealProvider = useStore((s) => s.providers.some((p) => p.kind !== 'demo' && providerReady(s, p)))
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <Logo className={compact ? 'size-10' : 'size-14'} />
      <h2 className={cn('font-semibold', compact ? 'text-lg' : 'text-2xl')}>一次提问，独立对比。</h2>
      <p className="max-w-sm text-sm leading-relaxed text-muted">每个模型保留独立上下文。新对话沿用这些分栏，但不会继承其中的消息。</p>
      {!hasRealProvider && (
        <div className="max-w-md rounded-2xl border border-line bg-sidebar p-4 text-left">
          <div className="text-sm font-medium">连接模型服务商</div>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">添加任意兼容 OpenAI 的接口，包括 CPA、New API、Sub2API 或本地服务器。</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => openSettings('providers')}>添加 API Key</Button>
            <Button size="sm" onClick={() => startDemo()}><Columns3 className="size-3.5" /> 演示：模型对比</Button>
          </div>
        </div>
      )}
    </div>
  )
}

const MESSAGE_TOP_PADDING = 24
const MAX_VISIBLE_USER_HEIGHT = 96

function MessageList({ session, compact }: { session: Session; compact: boolean }) {
  const running = useStore((s) => !!s.running[session.id])
  const anchorRequest = useStore((s) => s.scrollAnchors[session.id])
  const clearScrollAnchor = useStore((s) => s.clearScrollAnchor)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const positioned = useRef(false)
  const mounted = useRef(false)
  const messageCount = session.messages.length

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      queueMicrotask(() => {
        if (mounted.current) return
        const request = useStore.getState().scrollAnchors[session.id]
        if (request) clearScrollAnchor(session.id, request.requestId)
      })
    }
  }, [clearScrollAnchor, session.id])

  useLayoutEffect(() => {
    const el = scroller.current
    const body = content.current
    if (!el || !body) return
    if (anchorRequest) {
      const frame = requestAnimationFrame(() => {
        const target = body.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchorRequest.messageId)}"]`)
        if (!target) {
          clearScrollAnchor(session.id, anchorRequest.requestId)
          return
        }
        positioned.current = true
        const measureDesiredTop = () => Math.max(
          0,
          target.offsetTop + Math.max(0, target.offsetHeight - MAX_VISIBLE_USER_HEIGHT) - MESSAGE_TOP_PADDING,
        )
        const hadOverflow = el.scrollHeight > el.clientHeight
        let desiredTop = measureDesiredTop()
        body.style.minHeight = `calc(${desiredTop}px + 100%)`
        if (!hadOverflow && desiredTop > 0) {
          desiredTop = measureDesiredTop()
          body.style.minHeight = `calc(${desiredTop}px + 100%)`
        }
        el.scrollTop = desiredTop
        clearScrollAnchor(session.id, anchorRequest.requestId)
      })
      return () => cancelAnimationFrame(frame)
    }
    if (!positioned.current) {
      positioned.current = true
      body.style.minHeight = ''
      el.scrollTop = el.scrollHeight
    }
  }, [anchorRequest, clearScrollAnchor, messageCount, session.id])

  if (session.messages.length === 0) return <EmptyState compact={compact} />
  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant')
  const lastMessage = session.messages[session.messages.length - 1]
  const participant = session.participants[0]

  return (
    <div ref={scroller} className="@container h-full overflow-y-auto">
      <div ref={content} className={cn('relative mx-auto flex flex-col gap-6 py-6', compact ? 'px-2' : 'max-w-3xl px-6')}>
        {session.messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            sessionId={session.id}
            participant={message.participantId === participant?.id ? participant : undefined}
            compact={compact}
            canRegenerate={!running && message.id === lastAssistant?.id && message.id === lastMessage.id}
            canEdit={!running && message.role === 'user'}
          />
        ))}
      </div>
    </div>
  )
}

export function ChatPane({
  sessionId,
  multi,
  leading,
  trailing,
}: {
  sessionId: string
  multi: boolean
  leading?: ReactNode
  trailing?: ReactNode
}) {
  const session = useStore((s) => s.sessions[sessionId])
  const conversation = useStore((s) => s.conversations[s.sessions[sessionId]?.conversationId ?? ''])
  const focused = useStore((s) => s.focusedPane === sessionId)
  const running = useStore((s) => !!s.running[sessionId])
  const focusPane = useStore((s) => s.focusPane)
  const toggleTarget = useStore((s) => s.toggleTarget)
  const closeLane = useStore((s) => s.closeLane)
  const renameConversation = useStore((s) => s.renameConversation)
  const features = useFeatures()
  const [renaming, setRenaming] = useState(false)

  if (!session || !conversation) return null
  const broadcasting = multi && features.broadcast
  const excluded = !!session.broadcastExcluded

  const removeLane = () => {
    stop(sessionId)
    closeLane(sessionId)
  }

  return (
    <section onMouseDown={() => focusPane(sessionId)} className={cn('relative flex min-w-[340px] flex-1 flex-col border-line', multi && 'border-r last:border-r-0')}>
      {multi && <div className={cn('absolute inset-x-0 top-0 h-0.5 transition-colors', broadcasting ? (excluded ? 'bg-transparent' : 'bg-accent/70') : focused ? 'bg-accent' : 'bg-transparent')} />}
      <header className="flex h-12 shrink-0 items-center gap-1 px-2">
        {leading}
        <ModelButton session={session} />
        <EffortSelect session={session} />
        <div className="min-w-0 flex-1 px-1">
          {renaming ? (
            <input
              autoFocus
              defaultValue={conversation.title}
              className={cn(inputClass, 'h-8 py-1')}
              onBlur={(e) => { renameConversation(conversation.id, e.target.value); setRenaming(false) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') setRenaming(false)
              }}
            />
          ) : (
            <button type="button" onDoubleClick={() => setRenaming(true)} title="双击重命名整个对话" className="block max-w-full truncate text-left text-sm text-muted">
              {session.messages.length ? conversation.title : ''}
            </button>
          )}
        </div>
        {running && <span className="mr-1 size-2 animate-pulse rounded-full bg-accent" title="正在生成" />}
        {broadcasting && (
          <IconButton label={excluded ? '不接收同时发送的消息（点击接收）' : '接收同时发送的消息（点击排除）'} active={!excluded} onClick={() => toggleTarget(sessionId)}>
            <Radio className={cn('size-4', !excluded && 'text-accent')} />
          </IconButton>
        )}
        <PaneMenu session={session} conversation={conversation} onRename={() => setRenaming(true)} />
        {multi && <IconButton label="移除此模型分栏" onClick={removeLane}><X className="size-4" /></IconButton>}
        {trailing}
      </header>
      <div className="min-h-0 flex-1"><MessageList session={session} compact={multi} /></div>
    </section>
  )
}
