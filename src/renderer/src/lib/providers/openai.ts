// Chat Completions and Responses over raw HTTP. One adapter covers OpenAI and every server
// that implements the same API (Gemini's compatibility endpoint, OpenRouter,
// Groq, DeepSeek, Mistral, Ollama, LM Studio, vLLM, ...).
import type { AuthSpec } from '../../../../shared/bridge'
import { abortError, describeHttpError, httpFetch, isAbortError } from '../http'
import { runtime } from '../platform'
import { parseSSE, textChunks } from '../sse'
import type { ModelInfo, ProviderConfig } from '../types'
import { ProviderError, type ChatRequest, type ChatResult, type ChatTurn, type ProviderAdapter, type StreamHandlers } from './types'
import { streamResponses } from './responses'

function endpoint(provider: ProviderConfig, path: string): string {
  if (!provider.baseUrl) throw new ProviderError(`请在“设置 → 服务商”中为 ${provider.name} 设置 Base URL。`)
  return provider.baseUrl.replace(/\/+$/, '') + path
}

function auth(provider: ProviderConfig): AuthSpec | undefined {
  return provider.requiresKey
    ? { providerId: provider.id, header: 'authorization', prefix: 'Bearer ', baseUrl: provider.baseUrl }
    : undefined
}

function textWithDocuments(turn: ChatTurn): string {
  let text = turn.content
  for (const attachment of turn.attachments ?? []) {
    if (attachment.kind !== 'text') continue
    text += `${text ? '\n\n' : ''}Attachment: ${attachment.name}\n${attachment.text}`
  }
  return text
}

interface StreamChunk {
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }
    finish_reason?: string | null
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null
  error?: { message?: string } | string
}

function connectionError(provider: ProviderConfig, err: unknown): ProviderError {
  const reason = err instanceof Error ? err.message : String(err)
  const hint =
    runtime === 'web' && typeof window !== 'undefined'
      ? '服务商可能不允许网页发起请求；桌面应用不受此限制。'
      : ''
  return new ProviderError(`无法连接 ${provider.baseUrl}：${reason}。${hint}`)
}

async function streamChatCompletions(request: ChatRequest, handlers: StreamHandlers): Promise<ChatResult> {
  const { provider, model } = request
  const messages = [
    ...(request.system ? [{ role: 'system', content: request.system }] : []),
    ...request.messages.map((turn) => {
      const text = textWithDocuments(turn)
      const images = (turn.attachments ?? []).filter((attachment) => attachment.kind === 'image')
      if (images.length === 0) return { role: turn.role, content: text }
      const content: Array<Record<string, unknown>> = []
      if (text) content.push({ type: 'text', text })
      for (const image of images) content.push({ type: 'image_url', image_url: { url: image.dataUrl } })
      return { role: turn.role, content }
    }),
  ]
  const body: Record<string, unknown> = { model: model.id, messages, stream: true }
  if (request.temperature != null) body.temperature = request.temperature
  if (request.effort) body.reasoning_effort = request.effort
  const tokensParam = provider.maxTokensParam ?? 'none'
  if (tokensParam !== 'none') body[tokensParam] = request.maxOutputTokens
  if (provider.includeUsage) body.stream_options = { include_usage: true }

  let response: Response
  try {
    response = await httpFetch(endpoint(provider, '/chat/completions'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(body),
      auth: auth(provider),
      signal: request.signal,
    })
  } catch (err) {
    if (isAbortError(err)) throw abortError()
    if (err instanceof ProviderError) throw err
    throw connectionError(provider, err)
  }
  if (!response.ok) throw new ProviderError(await describeHttpError(response), response.status)
  if (!response.body) throw new ProviderError(`${provider.name} 返回了空响应。`)

  const result: ChatResult = {}
  try {
    for await (const event of parseSSE(textChunks(response.body))) {
      if (event.data === '[DONE]') break
      let chunk: StreamChunk
      try {
        chunk = JSON.parse(event.data) as StreamChunk
      } catch {
        continue
      }
      if (chunk.error) {
        const message = typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? '未知错误')
        throw new ProviderError(`${provider.name}：${message}`)
      }
      const choice = chunk.choices?.[0]
      const delta = choice?.delta
      if (delta) {
        if (delta.content) handlers.onText(delta.content)
        const reasoning = delta.reasoning_content ?? delta.reasoning
        if (reasoning) handlers.onReasoning(reasoning)
      }
      if (choice?.finish_reason) result.stopReason = choice.finish_reason
      if (chunk.usage) {
        result.inputTokens = chunk.usage.prompt_tokens
        result.outputTokens = chunk.usage.completion_tokens
      }
    }
  } catch (err) {
    if (isAbortError(err) || request.signal.aborted) throw abortError()
    throw err
  }
  if (result.stopReason === 'length') result.notice = '回答已达到输出 Token 上限。'
  if (result.stopReason === 'content_filter') result.notice = '服务商过滤了部分回答。'
  return result
}

export const openaiAdapter: ProviderAdapter = {
  stream(request: ChatRequest, handlers: StreamHandlers): Promise<ChatResult> {
    return request.provider.protocol === 'responses' ? streamResponses(request, handlers) : streamChatCompletions(request, handlers)
  },

  async listModels(provider: ProviderConfig, signal?: AbortSignal): Promise<ModelInfo[]> {
    let response: Response
    try {
      response = await httpFetch(endpoint(provider, '/models'), {
        headers: { accept: 'application/json' },
        auth: auth(provider),
        signal,
      })
    } catch (err) {
      if (isAbortError(err)) throw abortError()
      if (err instanceof ProviderError) throw err
      throw connectionError(provider, err)
    }
    if (!response.ok) throw new ProviderError(await describeHttpError(response), response.status)
    const json = (await response.json()) as unknown
    const record = json as { data?: unknown; models?: unknown }
    const items = (Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : Array.isArray(json) ? json : []) as Array<Record<string, unknown>>
    const filter = provider.modelFilter ? new RegExp(provider.modelFilter, 'i') : null
    const seen = new Set<string>()
    const models: ModelInfo[] = []
    for (const item of items) {
      const rawId = String(item.id ?? item.name ?? '')
      const id = rawId.replace(/^models\//, '')
      if (!id || seen.has(id) || (filter && !filter.test(id))) continue
      seen.add(id)
      const name = typeof item.name === 'string' && item.name !== rawId ? item.name : undefined
      const display = typeof item.display_name === 'string' ? item.display_name : name
      models.push({ id, label: display })
    }
    return models.sort((a, b) => a.id.localeCompare(b.id))
  },
}
