import { PanelLeft, Plus, SquarePen } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MAX_PANES, useActiveSessionIds, useStore } from '../store'
import { ChatPane } from './ChatPane'
import { Composer } from './Composer'
import { ModelPicker } from './ModelPicker'
import { QuickConversationSwitcher } from './QuickConversationSwitcher'
import { IconButton } from './ui'

function AddLane() {
  const addLane = useStore((s) => s.addLane)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <IconButton label="向此对话添加模型" onClick={(e) => setAnchor(e.currentTarget)}>
        <Plus className="size-4" />
      </IconButton>
      <ModelPicker anchor={anchor} open={!!anchor} onClose={() => setAnchor(null)} onSelect={addLane} align="end" />
    </>
  )
}

export function Workspace() {
  const panes = useActiveSessionIds()
  const sidebarOpen = useStore((s) => s.sidebarOpen)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const newChat = useStore((s) => s.newChat)
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | undefined>(undefined)
  const multi = panes.length > 1
  const showNotice = useCallback((text: string) => {
    clearTimeout(noticeTimer.current)
    setNotice(text)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 1800)
  }, [])
  useEffect(() => () => clearTimeout(noticeTimer.current), [])

  const leading = sidebarOpen ? null : (
    <>
      <IconButton label="显示侧边栏（Ctrl+B）" onClick={toggleSidebar}>
        <PanelLeft className="size-4" />
      </IconButton>
      <IconButton label="新对话（Ctrl+N）" onClick={() => newChat()}>
        <SquarePen className="size-4" />
      </IconButton>
      <span className="mx-1 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
    </>
  )

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-app">
      <div className="flex min-h-0 flex-1 overflow-x-auto">
        {panes.map((id, index) => (
          <ChatPane
            key={id}
            sessionId={id}
            multi={multi}
            leading={index === 0 ? leading : undefined}
            trailing={
              index === panes.length - 1 ? (
                <>
                  <QuickConversationSwitcher onNotice={showNotice} />
                  {panes.length < MAX_PANES && (
                    <>
                      <span className="mx-1 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
                      <AddLane />
                    </>
                  )}
                </>
              ) : undefined
            }
          />
        ))}
      </div>
      <Composer />
      {notice &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="fade-in pointer-events-none fixed left-1/2 top-14 z-[70] max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 truncate rounded-lg border border-line bg-raised px-3 py-2 text-xs text-fg shadow-xl"
          >
            {notice}
          </div>,
          document.body,
        )}
    </main>
  )
}
