import { describe, expect, it } from 'vitest'
import { chatTurns, systemPromptFor } from './prompt'
import type { Attachment, Message, Participant, Session, Settings } from './types'

const alice: Participant = { id: 'a', providerId: 'p', modelId: 'm1', name: 'Claude', color: '#000' }
const image: Attachment = {
  id: 'image',
  name: 'screen.png',
  kind: 'image',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,AA==',
  size: 1,
}

let n = 0
const msg = (role: Message['role'], content: string, extra: Partial<Message> = {}): Message => ({
  id: String(n++),
  role,
  content,
  createdAt: n,
  status: 'done',
  ...extra,
})

const session = (messages: Message[]): Session => ({
  id: 's',
  conversationId: 'c',
  participants: [alice],
  messages,
  createdAt: 0,
  updatedAt: 0,
})

describe('chatTurns', () => {
  it('maps only this lane and drops refused replies', () => {
    const history = [msg('user', 'q'), msg('assistant', 'other answer'), msg('assistant', 'partial', { status: 'refused' }), msg('user', 'q2')]
    expect(chatTurns(history)).toEqual([
      { role: 'user', content: 'q', attachments: undefined },
      { role: 'assistant', content: 'other answer', attachments: undefined },
      { role: 'user', content: 'q2', attachments: undefined },
    ])
  })

  it('keeps attachment-only turns and their data', () => {
    expect(chatTurns([msg('user', '', { attachments: [image] })])).toEqual([
      { role: 'user', content: '', attachments: [image] },
    ])
  })

  it('excludes legacy replies written by another model', () => {
    const history = [
      msg('user', 'Question'),
      msg('assistant', 'Own answer'),
      msg('assistant', 'Other model answer', { excludeFromContext: true }),
    ]
    expect(chatTurns(history).map((turn) => turn.content)).toEqual(['Question', 'Own answer', 'Please continue.'])
  })

  it('skips failed and empty replies and ends on a user turn', () => {
    const history = [msg('user', 'Go'), msg('assistant', 'Mine'), msg('assistant', '', { status: 'error', error: 'boom' })]
    const turns = chatTurns(history)
    expect(turns.at(-1)).toEqual({ role: 'user', content: 'Please continue.' })
    expect(turns.some((t) => t.content.includes('boom'))).toBe(false)
  })
})

describe('systemPromptFor', () => {
  it('uses lane instructions and participant instructions without other lanes', () => {
    const current = { ...session([]), systemPrompt: 'Lane instructions' }
    const settings = { defaultSystemPrompt: 'Global instructions' } as Settings
    expect(systemPromptFor(current, { ...alice, systemPrompt: 'Participant instructions' }, settings)).toBe(
      'Lane instructions\n\nParticipant instructions',
    )
  })
})
