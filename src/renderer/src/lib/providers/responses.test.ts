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
      id: 'responses',
      name: 'Responses',
      kind: 'openai',
      baseUrl: 'https://responses.example.test/v1/',
      enabled: true,
      requiresKey: true,
      models: [],
      protocol: 'responses',
      ...provider,
    },
    model: { id: 'model-r' },
    messages: [{ role: 'user', content: 'Hello' }],
    temperature: null,
    maxOutputTokens: 900,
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

describe('OpenAI Responses protocol', () => {
  it('uses instructions and streams output, both reasoning forms and usage', async () => {
    fetchMock.mockResolvedValue(
      sse([
        { type: 'response.reasoning_summary_part.added' },
        { type: 'response.reasoning_summary_text.delta', delta: 'Summary one' },
        { type: 'response.reasoning_summary_part.added' },
        { type: 'response.reasoning_summary_text.delta', delta: 'Summary two' },
        { type: 'response.reasoning_text.delta', delta: 'Raw reasoning' },
        { type: 'response.output_text.delta', delta: 'First ' },
        { type: 'response.output_text.delta', delta: 'answer' },
        {
          type: 'response.completed',
          response: { usage: { input_tokens: 20, output_tokens: 8 } },
        },
        '[DONE]',
      ]),
    )
    const sink = handlers()

    const result = await openaiAdapter.stream(
      makeRequest({ maxTokensParam: 'max_tokens' }, { system: 'Answer precisely', temperature: 0.2, effort: 'xhigh' }),
      sink,
    )

    const [url, options] = [fetchMock.mock.calls[0]?.[0], fetchMock.mock.calls[0]?.[1]!]
    expect(url).toBe('https://responses.example.test/v1/responses')
    expect(options.auth).toEqual({
      providerId: 'responses',
      header: 'authorization',
      prefix: 'Bearer ',
      baseUrl: 'https://responses.example.test/v1/',
    })
    expect(JSON.parse(options.body!)).toEqual({
      model: 'model-r',
      input: [{ role: 'user', content: 'Hello' }],
      stream: true,
      instructions: 'Answer precisely',
      temperature: 0.2,
      reasoning: { effort: 'xhigh' },
      max_output_tokens: 900,
    })
    expect(sink.onText.mock.calls).toEqual([['First '], ['answer']])
    expect(sink.onReasoning.mock.calls).toEqual([['Summary one'], ['\n\n'], ['Summary two'], ['Raw reasoning']])
    expect(result).toEqual({ stopReason: 'completed', inputTokens: 20, outputTokens: 8 })
  })

  it('uses input_image parts, inlines document text and omits empty effort', async () => {
    fetchMock.mockResolvedValue(sse([{ type: 'response.completed', response: {} }]))
    const request = makeRequest(
      {},
      {
        effort: '',
        messages: [
          {
            role: 'user',
            content: 'Inspect',
            attachments: [
              { id: 'doc', name: 'report.txt', kind: 'text', mimeType: 'text/plain', text: 'Report body', size: 11 },
              { id: 'img', name: 'scan.webp', kind: 'image', mimeType: 'image/webp', dataUrl: 'data:image/webp;base64,AA==', size: 1 },
            ],
          },
          { role: 'assistant', content: 'Prior response' },
        ],
      },
    )

    await openaiAdapter.stream(request, handlers())

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body!)
    expect(body.input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'Inspect\n\nAttachment: report.txt\nReport body' },
          { type: 'input_image', image_url: 'data:image/webp;base64,AA==' },
        ],
      },
      { role: 'assistant', content: 'Prior response' },
    ])
    expect(body).not.toHaveProperty('reasoning')
    expect(body).not.toHaveProperty('max_output_tokens')
    expect(body).not.toHaveProperty('stream_options')
  })

  it('returns incomplete results with usage and an output-limit notice', async () => {
    fetchMock.mockResolvedValue(
      sse([
        { type: 'response.output_text.delta', delta: 'Partial' },
        {
          type: 'response.incomplete',
          response: {
            incomplete_details: { reason: 'max_output_tokens' },
            usage: { input_tokens: 9, output_tokens: 900 },
          },
        },
      ]),
    )

    const result = await openaiAdapter.stream(makeRequest(), handlers())

    expect(result).toEqual({
      stopReason: 'incomplete',
      inputTokens: 9,
      outputTokens: 900,
      notice: 'The reply reached its output limit.',
    })
  })

  it('collects refusal deltas without treating them as answer text', async () => {
    fetchMock.mockResolvedValue(
      sse([
        { type: 'response.refusal.delta', delta: 'I cannot ' },
        { type: 'response.refusal.delta', delta: 'help with that.' },
        { type: 'response.refusal.done', refusal: 'I cannot help with that.' },
        { type: 'response.completed', response: {} },
      ]),
    )
    const sink = handlers()

    const result = await openaiAdapter.stream(makeRequest(), sink)

    expect(sink.onText).not.toHaveBeenCalled()
    expect(result.refusal).toEqual({ explanation: 'I cannot help with that.' })
  })

  it.each([
    [{ type: 'response.failed', response: { error: { code: 'server_error', message: 'Model failed' } } }, 'Model failed'],
    [{ type: 'error', code: 'rate_limit', message: 'Slow down' }, 'Slow down'],
  ])('surfaces terminal stream failures', async (event, message) => {
    fetchMock.mockResolvedValue(sse([event]))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toThrow(`Responses: ${message}`)
  })

  it('rejects truncated streams, HTTP failures and aborted requests', async () => {
    fetchMock.mockResolvedValueOnce(sse([{ type: 'response.output_text.delta', delta: 'Partial' }, '[DONE]']))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toThrow(
      'The connection closed before Responses finished the reply.',
    )

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Unsupported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toMatchObject({
      status: 400,
      message: 'Request failed (400): Unsupported',
    })

    fetchMock.mockRejectedValueOnce(new DOMException('Stopped', 'AbortError'))
    await expect(openaiAdapter.stream(makeRequest(), handlers())).rejects.toMatchObject({ name: 'AbortError' })
  })
})
