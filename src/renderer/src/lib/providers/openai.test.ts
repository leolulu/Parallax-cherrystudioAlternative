import { beforeEach, describe, expect, it, vi } from 'vitest'
import { httpFetch } from '../http'
import type { ProviderConfig } from '../types'
import { openaiAdapter } from './openai'
import type { ChatRequest } from './types'

vi.mock('../http', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, httpFetch: vi.fn() }
})

const fetchMock = vi.mocked(httpFetch)

function makeRequest(provider: Partial<ProviderConfig> = {}, overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    provider: {
      id: 'compatible',
      name: 'Compatible',
      kind: 'openai',
      baseUrl: 'https://api.example.test/v1/',
      enabled: true,
      requiresKey: true,
      models: [],
      ...provider,
    },
    model: { id: 'model-a' },
    messages: [{ role: 'user', content: 'Hello' }],
    temperature: null,
    maxOutputTokens: 512,
    signal: new AbortController().signal,
    ...overrides,
  }
}

function handlers() {
  return { onText: vi.fn(), onReasoning: vi.fn() }
}

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        const data = typeof event === 'string' ? event : JSON.stringify(event)
        controller.enqueue(encoder.encode(`data: ${data}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(body, { status: 200 })
}

beforeEach(() => {
  fetchMock.mockReset()
})

describe('OpenAI Chat Completions protocol', () => {
  it('uses the compatible request shape and streams text, reasoning and usage', async () => {
    fetchMock.mockResolvedValue(
      sse([
        { choices: [{ delta: { reasoning_content: 'Thinking' } }] },
        { choices: [{ delta: { content: 'Answer' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4 } },
        '[DONE]',
      ]),
    )
    const sink = handlers()
    const request = makeRequest(
      { maxTokensParam: 'max_completion_tokens', includeUsage: true },
      { system: 'Be terse', temperature: 0.4, effort: 'high' },
    )

    const result = await openaiAdapter.stream(request, sink)

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, options] = [fetchMock.mock.calls[0]?.[0], fetchMock.mock.calls[0]?.[1]!]
    expect(url).toBe('https://api.example.test/v1/chat/completions')
    expect(options.auth).toEqual({
      providerId: 'compatible',
      header: 'authorization',
      prefix: 'Bearer ',
      baseUrl: 'https://api.example.test/v1/',
    })
    expect(JSON.parse(options.body!)).toEqual({
      model: 'model-a',
      messages: [
        { role: 'system', content: 'Be terse' },
        { role: 'user', content: 'Hello' },
      ],
      stream: true,
      temperature: 0.4,
      reasoning_effort: 'high',
      max_completion_tokens: 512,
      stream_options: { include_usage: true },
    })
    expect(sink.onText.mock.calls).toEqual([['Answer']])
    expect(sink.onReasoning.mock.calls).toEqual([['Thinking']])
    expect(result).toEqual({ stopReason: 'stop', inputTokens: 12, outputTokens: 4 })
  })

  it('inlines documents and sends image data URLs without dropping turn text', async () => {
    fetchMock.mockResolvedValue(sse(['[DONE]']))
    const request = makeRequest(
      { protocol: 'chat-completions', maxTokensParam: 'none' },
      {
        effort: '',
        messages: [
          {
            role: 'user',
            content: 'Look at these',
            attachments: [
              { id: 'doc', name: 'notes.txt', kind: 'text', mimeType: 'text/plain', text: 'Document contents', size: 17 },
              { id: 'img', name: 'pixel.png', kind: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==', size: 1 },
            ],
          },
          {
            role: 'user',
            content: 'Read this',
            attachments: [
              { id: 'doc2', name: 'code.ts', kind: 'text', mimeType: 'text/plain', text: 'const x = 1', size: 11 },
            ],
          },
          { role: 'assistant', content: 'Earlier answer' },
        ],
      },
    )

    await openaiAdapter.stream(request, handlers())

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body!)
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at these\n\nAttachment: notes.txt\nDocument contents' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } },
        ],
      },
      { role: 'user', content: 'Read this\n\nAttachment: code.ts\nconst x = 1' },
      { role: 'assistant', content: 'Earlier answer' },
    ])
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(body).not.toHaveProperty('max_tokens')
    expect(body).not.toHaveProperty('max_completion_tokens')
  })

  it('surfaces HTTP and in-stream provider failures', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Bad model' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toMatchObject({
      status: 400,
      message: 'Request failed (400): Bad model',
    })

    fetchMock.mockResolvedValueOnce(sse([{ error: { message: 'Stream failed' } }]))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toThrow('Compatible: Stream failed')
  })

  it('preserves connection errors and normalizes aborts', async () => {
    fetchMock.mockRejectedValueOnce(new Error('socket closed'))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toThrow(
      'Could not reach https://api.example.test/v1/: socket closed.',
    )

    fetchMock.mockRejectedValueOnce(new DOMException('Stopped', 'AbortError'))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toMatchObject({ name: 'AbortError' })
  })
})
