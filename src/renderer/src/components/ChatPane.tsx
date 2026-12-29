import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
      <button type="button" title="Choose a model" onClick={(e) => setAnchor(e.currentTarget)} className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[15px] font-semibold hover:bg-hover">
        {participant ? (
          <>
            <Dot color={participant.color} />
            <span className="truncate">{modelLabel(provider, participant.modelId)}</span>
          </>
        ) : (
          <span className="text-muted">Choose a model</span>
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
          { value: '', label: 'Default effort' },
          { value: 'none', label: 'No reasoning' },
          { value: 'minimal', label: 'Minimal' },
          { value: 'low', label: 'Low effort' },
          { value: 'medium', label: 'Medium effort' },
          { value: 'high', label: 'High effort' },
          { value: 'xhigh', label: 'Extra high' },
        ]
      : [
          { value: '', label: 'Default effort' },
          { value: 'low', label: 'Low effort' },
          { value: 'medium', label: 'Medium effort' },
          { value: 'high', label: 'High effort' },
          { value: 'xhigh', label: 'Extra high' },
          { value: 'max', label: 'Max effort' },
        ]
  return (
    <select
      aria-label={`Reasoning effort for ${participant.name}`}
      title="Reasoning effort for this model only"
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
    <Dialog open onClose={onClose} title="Instructions for this model lane" className="max-w-xl">
      <div className="space-y-3 p-5">
        <p className="text-sm text-muted">Sent with every request in this lane only. Other models never receive it.</p>
        <textarea
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={fallback || 'e.g. Answer like a patient tutor. Use short paragraphs.'}
          className={cn(inputClass, 'min-h-40 resize-y')}
        />
        {!value && fallback && <p className="text-xs text-subtle">Leave empty to use the default from Settings → General.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => { updateSession(session.id, { systemPrompt: value.trim() || undefined }); onClose() }}>Save</Button>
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
      <IconButton label="Conversation options" onClick={(e) => setAnchor(e.currentTarget)}><Ellipsis className="size-4" /></IconButton>
      <Popover anchor={anchor} open={!!anchor} onClose={close} align="end" className="w-56">
        <MenuItem icon={<Pencil className="size-3.5" />} onClick={() => (close(), onRename())}>Rename conversation</MenuItem>
        <MenuItem icon={<FileText className="size-3.5" />} onClick={() => (close(), setInstructions(true))}>
          Lane instructions{session.systemPrompt ? ' (set)' : ''}
        </MenuItem>
        <MenuItem
          danger
          icon={<Trash2 className="size-3.5" />}
          onClick={() => {
            close()
            if (messageCount === 0 || window.confirm(`Delete "${conversation.title}" and all of its model histories?`)) deleteConversation(conversation.id)
          }}
        >
          Delete conversation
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
      <h2 className={cn('font-semibold', compact ? 'text-lg' : 'text-2xl')}>Ask once. Compare independently.</h2>
      <p className="max-w-sm text-sm leading-relaxed text-muted">Each model keeps its own context. New Chat reuses these lanes without carrying over their messages.</p>
      {!hasRealProvider && (
        <div className="max-w-md rounded-2xl border border-line bg-sidebar p-4 text-left">
          <div className="text-sm font-medium">Connect a model provider</div>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">Add any OpenAI-compatible endpoint, including CPA, New API, Sub2API or a local server.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => openSettings('providers')}>Add an API key</Button>
            <Button size="sm" onClick={() => startDemo()}><Columns3 className="size-3.5" /> Demo: compare models</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function MessageList({ session, compact }: { session: Session; compact: boolean }) {
  const running = useStore((s) => !!s.running[session.id])
  const scroller = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const lastCount = useRef(session.messages.length)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const grew = session.messages.length > lastCount.current
    lastCount.current = session.messages.length
    if (grew && session.messages[session.messages.length - 1]?.role === 'user') stickToBottom.current = true
    if (stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [session.messages])

  if (session.messages.length === 0) return <EmptyState compact={compact} />
  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant')
  const lastMessage = session.messages[session.messages.length - 1]
  const participant = session.participants[0]

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}
      className="@container h-full overflow-y-auto"
    >
      <div className={cn('mx-auto flex flex-col gap-6 py-6', compact ? 'px-4' : 'max-w-3xl px-6')}>
        {session.messages.map((message) => (
          <MessageView
            key={message.id}
            message={message}
            sessionId={session.id}
            participant={message.participantId === participant?.id ? participant : undefined}
            canRegenerate={!running && message.id === lastAssistant?.id && message.id === lastMessage.id}
            canEdit={!running && message.role === 'user'}
          />
        ))}
      </div>
    </div>
  )
}

export function ChatPane({ sessionId, multi, leading }: { sessionId: string; multi: boolean; leading?: ReactNode }) {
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
    if (session.messages.length && !window.confirm(`Remove ${session.participants[0]?.name ?? 'this model'} and its history from this conversation?`)) return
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
            <button type="button" onDoubleClick={() => setRenaming(true)} title="Double-click to rename the whole conversation" className="block max-w-full truncate text-left text-sm text-muted">
              {session.messages.length ? conversation.title : ''}
            </button>
          )}
        </div>
        {running && <span className="mr-1 size-2 animate-pulse rounded-full bg-accent" title="Generating" />}
        {broadcasting && (
          <IconButton label={excluded ? 'Not receiving broadcasts (click to include)' : 'Receives broadcasts (click to exclude)'} active={!excluded} onClick={() => toggleTarget(sessionId)}>
            <Radio className={cn('size-4', !excluded && 'text-accent')} />
          </IconButton>
        )}
        <PaneMenu session={session} conversation={conversation} onRename={() => setRenaming(true)} />
        {multi && <IconButton label="Remove this model lane" onClick={removeLane}><X className="size-4" /></IconButton>}
      </header>
      <div className="min-h-0 flex-1"><MessageList session={session} compact={multi} /></div>
    </section>
  )
}
