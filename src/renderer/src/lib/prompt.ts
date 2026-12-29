// Builds one model lane's request history. No other lane is read here.
import type { ChatTurn } from './providers/types'
import type { Message, Participant, Session, Settings } from './types'

const usable = (m: Message) =>
  !m.excludeFromContext &&
  (m.content.trim().length > 0 || !!m.attachments?.length) &&
  m.status !== 'error' &&
  m.status !== 'refused'

export type PromptSettings = Pick<Settings, 'defaultSystemPrompt'>

export function systemPromptFor(session: Session, participant: Participant, settings: PromptSettings): string | undefined {
  const parts = [
    (session.systemPrompt ?? '').trim() || settings.defaultSystemPrompt.trim(),
    (participant.systemPrompt ?? '').trim(),
  ].filter(Boolean)
  return parts.length ? parts.join('\n\n') : undefined
}

/** A lane maps directly onto user/assistant turns, including its own attachments. */
export function chatTurns(messages: Message[]): ChatTurn[] {
  return normalize(
    messages.filter(usable).map((m) => ({ role: m.role, content: m.content, attachments: m.attachments })),
    { opening: '(The conversation starts here.)', nudge: 'Please continue.' },
  )
}

/** Merges consecutive same-role turns and makes the list start and end with a user turn. */
function normalize(turns: ChatTurn[], fillers: { opening: string; nudge: string }): ChatTurn[] {
  const out: ChatTurn[] = []
  for (const turn of turns) {
    const last = out[out.length - 1]
    if (last && last.role === turn.role) {
      last.content += `\n\n${turn.content}`
      if (last.attachments || turn.attachments) {
        last.attachments = [...(last.attachments ?? []), ...(turn.attachments ?? [])]
      }
    } else {
      out.push({ ...turn, attachments: turn.attachments ? [...turn.attachments] : undefined })
    }
  }
  if (out.length && out[0].role === 'assistant') out.unshift({ role: 'user', content: fillers.opening })
  if (out.length && out[out.length - 1].role === 'assistant') out.push({ role: 'user', content: fillers.nudge })
  return out
}

export function autoTitle(text: string): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ')
  return line.length > 52 ? `${line.slice(0, 51)}…` : line || 'New chat'
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}
