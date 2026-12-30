import { describe, expect, it } from 'vitest'
import { conversationGroups } from './format'
import { adjacentConversation, filterConversationHistory } from './conversation-history'
import type { Conversation, Session } from './types'

function conversation(id: string, updatedAt: number, pinned = false): Conversation {
  return { id, title: `标题 ${id}`, sessionIds: [`session-${id}`], createdAt: updatedAt, updatedAt, pinned }
}

function session(id: string, text = '消息'): Session {
  return {
    id: `session-${id}`,
    conversationId: id,
    participants: [],
    messages: text ? [{ id: `message-${id}`, role: 'user', content: text, status: 'done', createdAt: 1 }] : [],
    createdAt: 1,
    updatedAt: 1,
  }
}

describe('conversation history navigation', () => {
  it('uses the sidebar order: pinned first, then newest, excluding empty conversations', () => {
    const conversations = {
      a: conversation('a', 300),
      b: conversation('b', 100, true),
      c: conversation('c', 200),
      empty: conversation('empty', 400),
    }
    const sessions = {
      'session-a': session('a'),
      'session-b': session('b'),
      'session-c': session('c'),
      'session-empty': session('empty', ''),
    }
    const history = conversationGroups(filterConversationHistory(conversations, sessions)).flatMap((group) => group.conversations)
    expect(history.map((item) => item.id)).toEqual(['b', 'a', 'c'])
  })

  it('keeps title, message, and attachment search behavior', () => {
    const conversations = { a: conversation('a', 300), b: conversation('b', 200), c: conversation('c', 100) }
    const sessions = { 'session-a': session('a', '独特正文'), 'session-b': session('b', '普通内容'), 'session-c': session('c', '其他内容') }
    sessions['session-c'].messages[0].attachments = [
      { id: 'attachment', kind: 'text', name: '特殊代码.ts', mimeType: 'text/plain', text: 'code', size: 4 },
    ]
    expect(filterConversationHistory(conversations, sessions, '标题 b').map((item) => item.id)).toEqual(['b'])
    expect(filterConversationHistory(conversations, sessions, '独特正文').map((item) => item.id)).toEqual(['a'])
    expect(filterConversationHistory(conversations, sessions, '特殊代码').map((item) => item.id)).toEqual(['c'])
  })

  it('moves one step, stops at both ends, and starts at the newest conversation from an empty chat', () => {
    const history = [conversation('a', 300), conversation('b', 200), conversation('c', 100)]
    expect(adjacentConversation(history, 'b', -1)?.conversation.id).toBe('a')
    expect(adjacentConversation(history, 'b', 1)?.conversation.id).toBe('c')
    expect(adjacentConversation(history, 'a', -1)).toBeNull()
    expect(adjacentConversation(history, 'c', 1)).toBeNull()
    expect(adjacentConversation(history, null, -1)?.conversation.id).toBe('a')
    expect(adjacentConversation(history, null, 1)?.conversation.id).toBe('a')
    expect(adjacentConversation([], null, 1)).toBeNull()
  })
})
