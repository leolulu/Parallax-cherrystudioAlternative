import type { Conversation, Session } from './types'

export function filterConversationHistory(
  conversations: Record<string, Conversation>,
  sessions: Record<string, Session>,
  query = '',
): Conversation[] {
  const q = query.trim().toLowerCase()
  return Object.values(conversations).filter((conversation) => {
    const lanes = conversation.sessionIds.map((id) => sessions[id]).filter((session): session is Session => !!session)
    return (
      lanes.some((session) => session.messages.length > 0) &&
      (!q ||
        conversation.title.toLowerCase().includes(q) ||
        lanes.some((session) =>
          session.messages.some(
            (message) =>
              message.content.toLowerCase().includes(q) ||
              message.attachments?.some((attachment) => attachment.name.toLowerCase().includes(q)),
          ),
        ))
    )
  })
}

export function adjacentConversation(
  history: Conversation[],
  activeId: string | null,
  direction: -1 | 1,
): { conversation: Conversation; index: number } | null {
  const activeIndex = history.findIndex((conversation) => conversation.id === activeId)
  const index = activeIndex < 0 ? 0 : activeIndex + direction
  const conversation = history[index]
  return conversation ? { conversation, index } : null
}
