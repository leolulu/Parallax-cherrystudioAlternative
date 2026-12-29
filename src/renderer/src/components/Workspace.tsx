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
    <div className="flex w-12 shrink-0 items-start justify-center border-l border-line pt-2">
      <IconButton label="Add a model to this conversation" onClick={(e) => setAnchor(e.currentTarget)}>
        <Plus className="size-4" />
      </IconButton>
      <ModelPicker anchor={anchor} open={!!anchor} onClose={() => setAnchor(null)} onSelect={addLane} align="end" />
    </div>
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
      <IconButton label="Show sidebar (Ctrl+B)" onClick={toggleSidebar}>
        <PanelLeft className="size-4" />
      </IconButton>
      <IconButton label="New chat (Ctrl+N)" onClick={() => newChat()}>
        <SquarePen className="size-4" />
      </IconButton>
    </>
  )

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-app">
      <div className="flex min-h-0 flex-1 overflow-x-auto">
        {panes.map((id, index) => (
          <ChatPane key={id} sessionId={id} multi={multi} leading={index === 0 ? leading : undefined} />
        ))}
        {panes.length > 0 && panes.length < MAX_PANES && <AddLane />}
      </div>
      <Composer />
    </main>
  )
}
