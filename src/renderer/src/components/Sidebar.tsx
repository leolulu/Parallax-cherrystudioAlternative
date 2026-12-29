import { useMemo, useState, type ReactNode } from 'react'
import { Columns3, Ellipsis, MessageSquare, PanelLeftClose, Pencil, Pin, PinOff, Search, Settings, SquarePen, Trash2 } from 'lucide-react'
import { conversationGroups } from '../lib/format'
import type { Conversation, Session } from '../lib/types'
import { providerReady, useStore } from '../store'
import { IconButton, Logo, MenuItem, Popover, cn, inputClass } from './ui'

function NavButton({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-fg hover:bg-hover">
      <span className="flex size-4 items-center justify-center text-muted">{icon}</span>
      <span className="flex-1">{label}</span>
      {hint && <span className="text-[11px] text-subtle">{hint}</span>}
    </button>
  )
}

function ConversationItem({ conversation, active }: { conversation: Conversation; active: boolean }) {
  const openConversation = useStore((s) => s.openConversation)
  const updateConversation = useStore((s) => s.updateConversation)
  const renameConversation = useStore((s) => s.renameConversation)
  const deleteConversation = useStore((s) => s.deleteConversation)
  const sessions = useStore((s) => s.sessions)
  const running = useStore((s) => conversation.sessionIds.some((id) => s.running[id]))
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [renaming, setRenaming] = useState(false)
  const lanes = conversation.sessionIds.map((id) => sessions[id]).filter((s): s is Session => !!s)
  const messageCount = lanes.reduce((n, s) => n + s.messages.length, 0)
  const close = () => setMenu(null)

  if (renaming) {
    return (
      <input
        autoFocus
        defaultValue={conversation.title}
        className={cn(inputClass, 'h-8 py-1')}
        onBlur={(e) => {
          renameConversation(conversation.id, e.target.value)
          setRenaming(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') setRenaming(false)
        }}
      />
    )
  }

  return (
    <div className={cn('group relative flex items-center rounded-lg text-sm', active ? 'bg-hover' : 'hover:bg-hover')}>
      <button type="button" onClick={() => openConversation(conversation.id)} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left">
        {lanes.length > 1 ? <Columns3 className="size-3.5 shrink-0 text-muted" /> : <MessageSquare className="size-3.5 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1 truncate">{conversation.title}</span>
        {running && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
        <span className="flex shrink-0 -space-x-1 group-hover:hidden">
          {lanes.slice(0, 3).map((session) => (
            <span key={session.id} className="size-2 rounded-full ring-1 ring-sidebar" style={{ backgroundColor: session.participants[0]?.color ?? '#8f8f8f' }} />
          ))}
        </span>
      </button>
      <div className={cn('hidden shrink-0 items-center pr-1 group-hover:flex', menu && 'flex')}>
        <IconButton label="More" className="size-7" onClick={(e) => setMenu(e.currentTarget)}>
          <Ellipsis className="size-3.5" />
        </IconButton>
      </div>
      <Popover anchor={menu} open={!!menu} onClose={close} align="end" className="w-44">
        <MenuItem icon={<Pencil className="size-3.5" />} onClick={() => (close(), setRenaming(true))}>
          Rename
        </MenuItem>
        <MenuItem
          icon={conversation.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
          onClick={() => (close(), updateConversation(conversation.id, { pinned: !conversation.pinned }))}
        >
          {conversation.pinned ? 'Unpin' : 'Pin'}
        </MenuItem>
        <MenuItem
          danger
          icon={<Trash2 className="size-3.5" />}
          onClick={() => {
            close()
            if (messageCount === 0 || window.confirm(`Delete "${conversation.title}" and all of its model histories?`)) {
              deleteConversation(conversation.id)
            }
          }}
        >
          Delete
        </MenuItem>
      </Popover>
    </div>
  )
}

export function Sidebar() {
  const open = useStore((s) => s.sidebarOpen)
  const conversations = useStore((s) => s.conversations)
  const sessions = useStore((s) => s.sessions)
  const activeConversationId = useStore((s) => s.activeConversationId)
  const newChat = useStore((s) => s.newChat)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const openSettings = useStore((s) => s.openSettings)
  const setNewCompareOpen = useStore((s) => s.setNewCompareOpen)
  const readyCount = useStore((s) => s.providers.filter((p) => p.kind !== 'demo' && providerReady(s, p)).length)
  const [query, setQuery] = useState('')

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = Object.values(conversations).filter((conversation) => {
      const lanes = conversation.sessionIds.map((id) => sessions[id]).filter((s): s is Session => !!s)
      return (
        lanes.some((s) => s.messages.length > 0) &&
        (!q ||
          conversation.title.toLowerCase().includes(q) ||
          lanes.some((s) => s.messages.some((m) => m.content.toLowerCase().includes(q) || m.attachments?.some((a) => a.name.toLowerCase().includes(q)))))
      )
    })
    return conversationGroups(list)
  }, [conversations, sessions, query])

  if (!open) return null

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="flex h-12 items-center justify-between pl-3.5 pr-2">
        <div className="flex items-center gap-2">
          <Logo className="size-6" />
          <span className="text-[15px] font-semibold tracking-tight">Parallax</span>
        </div>
        <IconButton label="Hide sidebar (Ctrl+B)" onClick={toggleSidebar}>
          <PanelLeftClose className="size-4" />
        </IconButton>
      </div>

      <nav className="space-y-0.5 px-2">
        <NavButton icon={<SquarePen className="size-4" />} label="New chat" hint="Ctrl+N" onClick={() => newChat()} />
        <NavButton icon={<Columns3 className="size-4" />} label="Compare models" onClick={() => setNewCompareOpen(true)} />
      </nav>

      <div className="px-2 pt-3">
        <label className="flex items-center gap-2 rounded-lg border border-line bg-app px-2.5">
          <Search className="size-3.5 text-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats"
            className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-subtle"
          />
        </label>
      </div>

      <div className="mt-2 flex-1 overflow-y-auto px-2 pb-2">
        {groups.length === 0 && <p className="px-2.5 py-6 text-center text-xs text-subtle">{query ? 'No chats match.' : 'Your chats will appear here.'}</p>}
        {groups.map((group) => (
          <div key={group.label} className="mb-3">
            <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold text-subtle">{group.label}</div>
            <div className="space-y-0.5">
              {group.conversations.map((conversation) => (
                <ConversationItem key={conversation.id} conversation={conversation} active={conversation.id === activeConversationId} />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-line p-2">
        <NavButton icon={<Settings className="size-4" />} label="Settings" hint="Ctrl+," onClick={() => openSettings()} />
        <button type="button" onClick={() => openSettings('providers')} className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-muted hover:bg-hover">
          <span className={cn('size-1.5 rounded-full', readyCount ? 'bg-ok' : 'bg-warn')} />
          {readyCount ? `${readyCount} provider${readyCount > 1 ? 's' : ''} connected` : 'No API keys yet: add one'}
        </button>
      </div>
    </aside>
  )
}
