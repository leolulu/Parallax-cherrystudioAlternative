import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation, ProviderConfig, Session } from './types'
import { sendPrompt, stop, stopAll } from './engine'
import { setTransport } from './http'
import { DEFAULT_SETTINGS, useStore } from '../store'

vi.mock('idb-keyval', () => ({
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue(undefined),
  del: vi.fn().mockResolvedValue(undefined),
}))

const providers: ProviderConfig[] = [
  {
    id: 'p',
    name: 'Mock',
    kind: 'openai',
    baseUrl: 'https://mock.example/v1',
    enabled: true,
    requiresKey: false,
    models: [{ id: 'ok' }, { id: 'fail' }],
    protocol: 'chat-completions',
  },
]

function lane(id: string, modelId: string): Session {
  return {
    id,
    conversationId: 'c',
    participants: [{ id: `participant-${id}`, providerId: 'p', modelId, name: modelId, color: '#123456' }],
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }
}

function stream(text: string): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\n`))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
}

beforeAll(async () => {
  await vi.waitFor(() => expect(useStore.getState().hydrated).toBe(true))
})

beforeEach(() => {
  const conversation: Conversation = { id: 'c', title: 'New chat', sessionIds: ['ok', 'fail'], createdAt: 1, updatedAt: 1 }
  useStore.setState({
    conversations: { c: conversation },
    sessions: { ok: lane('ok', 'ok'), fail: lane('fail', 'fail') },
    providers,
    settings: { ...DEFAULT_SETTINGS, features: { ...DEFAULT_SETTINGS.features } },
    activeConversationId: 'c',
    focusedPane: 'ok',
    running: {},
    hydrated: true,
  })
})

afterEach(() => {
  stopAll()
  setTransport(null)
  vi.restoreAllMocks()
})

describe('independent broadcast contexts', () => {
  it('keeps second-round histories separate and isolates one lane failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bodies: Record<string, Array<Array<Record<string, unknown>>>> = { ok: [], fail: [] }
    setTransport(async (_url, options) => {
      const body = JSON.parse(options.body!) as { model: string; messages: Array<Record<string, unknown>> }
      bodies[body.model].push(body.messages)
      return body.model === 'fail'
        ? new Response(JSON.stringify({ error: { message: 'simulated failure' } }), { status: 500, headers: { 'content-type': 'application/json' } })
        : stream('Answer only for OK')
    })

    sendPrompt('First question', ['ok', 'fail'])
    await vi.waitFor(() => {
      expect(useStore.getState().sessions.ok.messages.at(-1)?.status).toBe('done')
      expect(useStore.getState().sessions.fail.messages.at(-1)?.status).toBe('error')
      expect(useStore.getState().running.ok).toBeUndefined()
      expect(useStore.getState().running.fail).toBeUndefined()
    })
    expect(useStore.getState().sessions.ok.messages.at(-1)?.content).toBe('Answer only for OK')
    expect(useStore.getState().sessions.fail.messages.at(-1)?.error).toContain('simulated failure')

    sendPrompt('Second question', ['ok', 'fail'])
    await vi.waitFor(() => {
      expect(useStore.getState().sessions.ok.messages).toHaveLength(4)
      expect(useStore.getState().sessions.fail.messages).toHaveLength(4)
      expect(useStore.getState().running.ok).toBeUndefined()
      expect(useStore.getState().running.fail).toBeUndefined()
    })

    const okSecondRound = bodies.ok[1]
    expect(okSecondRound.map((m) => m.content)).toEqual(['First question', 'Answer only for OK', 'Second question'])
    const failSecondRound = bodies.fail[1]
    expect(failSecondRound.map((m) => m.content)).toEqual(['First question\n\nSecond question'])
    expect(JSON.stringify(failSecondRound)).not.toContain('Answer only for OK')
  })

  it('marks an aborted reply as stopped after preserving streamed text', async () => {
    const encoder = new TextEncoder()
    setTransport(async (_url, options) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial answer' } }] })}\n\n`))
            options.signal?.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')), { once: true })
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    )

    sendPrompt('Stop this', ['ok'])
    await vi.waitFor(() => expect(useStore.getState().sessions.ok.messages.at(-1)?.content).toBe('Partial answer'))
    stop('ok')
    await vi.waitFor(() => {
      expect(useStore.getState().sessions.ok.messages.at(-1)?.status).toBe('stopped')
      expect(useStore.getState().running.ok).toBeUndefined()
    })
    expect(useStore.getState().sessions.ok.messages[0].content).toBe('Stop this')
  })

  it('rejects images explicitly instead of silently dropping them', async () => {
    const fetchMock = vi.fn()
    setTransport(fetchMock)
    sendPrompt('Look at this', ['ok'], [
      { id: 'image', name: 'screen.png', kind: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==', size: 1 },
    ])
    await vi.waitFor(() => expect(useStore.getState().sessions.ok.messages.at(-1)?.status).toBe('error'))
    expect(useStore.getState().sessions.ok.messages.at(-1)?.error).toContain('attachment was not sent')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
