import { ArrowDown, ArrowUp, Check, Columns3, History, MessageSquare } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { adjacentConversation, filterConversationHistory } from '../lib/conversation-history'
import { conversationGroups } from '../lib/format'
import type { Conversation } from '../lib/types'
import { useStore } from '../store'
import { IconButton, MenuItem, Popover, cn } from './ui'

export function QuickConversationSwitcher({ onNotice }: { onNotice: (text: string) => void }) {
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const conversations = useStore((s) => s.conversations)
  const sessions = useStore((s) => s.sessions)
  const running = useStore((s) => s.running)
  const activeConversationId = useStore((s) => s.activeConversationId)
  const openConversation = useStore((s) => s.openConversation)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const history = useMemo(
    () => conversationGroups(filterConversationHistory(conversations, sessions)).flatMap((group) => group.conversations),
    [conversations, sessions],
  )
  const activeIndex = history.findIndex((conversation) => conversation.id === activeConversationId)

  useEffect(() => {
    if (sidebarOpen) setAnchor(null)
  }, [sidebarOpen])

  const selectConversation = useCallback(
    (conversation: Conversation, index: number) => {
      openConversation(conversation.id)
      setAnchor(null)
      onNotice(`${index + 1} / ${history.length} · ${conversation.title}`)
    },
    [history.length, onNotice, openConversation],
  )

  const step = useCallback(
    (direction: -1 | 1) => {
      if (history.length === 0) {
        onNotice('暂无历史对话')
        return
      }
      const currentIndex = history.findIndex((conversation) => conversation.id === activeConversationId)
      if ((currentIndex === 0 && direction === -1) || (currentIndex === history.length - 1 && direction === 1)) {
        onNotice(direction === -1 ? '已经是上一条对话' : '已经是下一条对话')
        return
      }
      const target = adjacentConversation(history, activeConversationId, direction)
      if (target) selectConversation(target.conversation, target.index)
    },
    [activeConversationId, history, onNotice, selectConversation],
  )

  useEffect(() => {
    if (sidebarOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      if (document.querySelector('[aria-modal="true"]')) return
      const target = event.target
      if (target instanceof HTMLInputElement || (target instanceof HTMLElement && target.isContentEditable)) return
      event.preventDefault()
      event.stopPropagation()
      step(event.key === 'ArrowUp' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen, step])

  if (sidebarOpen) return null
  const open = !!anchor

  return (
    <>
      <IconButton
        label="快速切换对话（Alt+↑ / Alt+↓）"
        active={open}
        disabled={history.length === 0}
        aria-expanded={open}
        onClick={(event) => setAnchor(open ? null : event.currentTarget)}
      >
        <History className="size-4" />
      </IconButton>
      <Popover anchor={anchor} open={open} onClose={() => setAnchor(null)} align="end" className="w-80 max-w-[calc(100vw-16px)] p-1.5">
        <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1 text-xs text-muted">
          <span>切换对话</span>
          <span>{activeIndex >= 0 ? `${activeIndex + 1} / ${history.length}` : `${history.length} 条历史`}</span>
        </div>
        <MenuItem icon={<ArrowUp className="size-3.5" />} disabled={activeIndex === 0} onClick={() => step(-1)}>
          <span className="flex-1">上一条对话</span>
          <kbd className="text-[11px] text-subtle">Alt ↑</kbd>
        </MenuItem>
        <MenuItem icon={<ArrowDown className="size-3.5" />} disabled={activeIndex === history.length - 1} onClick={() => step(1)}>
          <span className="flex-1">下一条对话</span>
          <kbd className="text-[11px] text-subtle">Alt ↓</kbd>
        </MenuItem>
        <div className="my-1 border-t border-line" />
        <div className="px-2.5 py-1 text-[11px] text-subtle">历史对话</div>
        <div className="max-h-[50vh] overflow-y-auto">
          {history.map((conversation, index) => {
            const isRunning = conversation.sessionIds.some((id) => running[id])
            const multi = conversation.sessionIds.length > 1
            return (
              <button
                type="button"
                key={conversation.id}
                onClick={() => selectConversation(conversation, index)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm',
                  index === activeIndex ? 'bg-hover text-fg' : 'text-fg hover:bg-hover',
                )}
              >
                {multi ? (
                  <Columns3 className="size-3.5 shrink-0 text-muted" />
                ) : (
                  <MessageSquare className="size-3.5 shrink-0 text-muted" />
                )}
                <span className="min-w-0 flex-1 truncate">{conversation.title}</span>
                {isRunning && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" aria-label="正在生成" />}
                {index === activeIndex && <Check className="size-3.5 shrink-0 text-accent" />}
              </button>
            )
          })}
        </div>
      </Popover>
    </>
  )
}
