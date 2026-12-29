import { PanelLeft, Plus, SquarePen } from 'lucide-react'
import { useState } from 'react'
import { MAX_PANES, useActiveSessionIds, useStore } from '../store'
import { ChatPane } from './ChatPane'
import { Composer } from './Composer'
import { ModelPicker } from './ModelPicker'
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
  const multi = panes.length > 1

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
              index === panes.length - 1 && panes.length < MAX_PANES ? (
                <>
                  <span className="mx-1 h-4 w-px shrink-0 bg-line" aria-hidden="true" />
                  <AddLane />
                </>
              ) : undefined
            }
          />
        ))}
      </div>
      <Composer />
    </main>
  )
}
