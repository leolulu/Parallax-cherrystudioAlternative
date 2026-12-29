// OpenAI-compatible Responses API over raw HTTP. Authentication is always the
// provider's API key; this adapter has no dependency on ChatGPT sign-in.
import type { AuthSpec } from '../../../../shared/bridge'
import { abortError, describeHttpError, httpFetch, isAbortError } from '../http'
import { runtime } from '../platform'
import { parseSSE, textChunks } from '../sse'
import type { ProviderConfig } from '../types'
import { ProviderError, type ChatRequest, type ChatResult, type ChatTurn, type StreamHandlers } from './types'

interface ResponseError {
  code?: string | null
  message?: string | null
  param?: string | null
}

interface StreamEvent {
  type?: string
  delta?: string
  refusal?: string
  code?: string
  message?: string
  param?: string
  error?: ResponseError | null
  response?: {
    usage?: { input_tokens?: number; output_tokens?: number } | null
    error?: ResponseError | null
    incomplete_details?: { reason?: string } | null
  }
}

function endpoint(provider: ProviderConfig): string {
  if (!provider.baseUrl) throw new ProviderError(`Set a base URL for ${provider.name} in Settings → Providers.`)
  return provider.baseUrl.replace(/\/+$/, '') + '/responses'
}

function auth(provider: ProviderConfig): AuthSpec | undefined {
  return provider.requiresKey
    ? { providerId: provider.id, header: 'authorization', prefix: 'Bearer ', baseUrl: provider.baseUrl }
    : undefined
}

function connectionError(provider: ProviderConfig, err: unknown): ProviderError {
  const reason = err instanceof Error ? err.message : String(err)
  const hint =
    runtime === 'web' && typeof window !== 'undefined'
      ? ' The provider may not allow requests from a web page; the desktop app does not have this limit.'
      : ''
  return new ProviderError(`Could not reach ${provider.baseUrl}: ${reason}.${hint}`)
}

function textWithDocuments(turn: ChatTurn): string {
  let text = turn.content
  for (const attachment of turn.attachments ?? []) {
    if (attachment.kind !== 'text') continue
    text += `${text ? '\n\n' : ''}Attachment: ${attachment.name}\n${attachment.text}`
  }
  return text
}

function input(request: ChatRequest): Array<Record<string, unknown>> {
  return request.messages.map((turn) => {
    const text = textWithDocuments(turn)
    const images = (turn.attachments ?? []).filter((attachment) => attachment.kind === 'image')
    if (images.length === 0) return { role: turn.role, content: text }
    const content: Array<Record<string, unknown>> = []
    if (text) content.push({ type: 'input_text', text })
    for (const image of images) content.push({ type: 'input_image', image_url: image.dataUrl })
    return { role: turn.role, content }
  })
}

function providerError(provider: ProviderConfig, error: ResponseError | null | undefined): ProviderError {
  return new ProviderError(`${provider.name}: ${error?.message ?? 'Unknown error'}`, undefined, error?.code ?? undefined)
}

function incompleteNotice(reason: string | undefined): string {
  if (reason === 'max_output_tokens') return 'The reply reached its output limit.'
  if (reason === 'content_filter') return 'Part of this reply was filtered.'
  return `The reply stopped early${reason ? ` (${reason})` : ''}.`
}

export async function streamResponses(request: ChatRequest, handlers: StreamHandlers): Promise<ChatResult> {
  const { provider } = request
  const body: Record<string, unknown> = {
    model: request.model.id,
    input: input(request),
    stream: true,
  }
  if (request.system) body.instructions = request.system
  if (request.temperature != null) body.temperature = request.temperature
  if (request.effort) body.reasoning = { effort: request.effort }
  if ((provider.maxTokensParam ?? 'none') !== 'none') body.max_output_tokens = request.maxOutputTokens

  let response: Response
  try {
    response = await httpFetch(endpoint(provider), {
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
  if (!response.body) throw new ProviderError(`${provider.name} returned an empty response.`)

  const result: ChatResult = {}
  let finished = false
  let summaryParts = 0
  let reasoningParts = 0
  let refusal = ''
  try {
    for await (const event of parseSSE(textChunks(response.body))) {
      if (!event.data || event.data === '[DONE]') break
      let data: StreamEvent
      try {
        data = JSON.parse(event.data) as StreamEvent
      } catch {
        continue
      }
      switch (data.type) {
        case 'response.output_text.delta':
          if (data.delta) handlers.onText(data.delta)
          break
        case 'response.reasoning_summary_part.added':
          if (summaryParts++ > 0) handlers.onReasoning('\n\n')
          break
        case 'response.reasoning_part.added':
          if (reasoningParts++ > 0) handlers.onReasoning('\n\n')
          break
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
          if (data.delta) handlers.onReasoning(data.delta)
          break
        case 'response.refusal.delta':
          if (data.delta) {
            refusal += data.delta
            result.refusal = { explanation: refusal }
          }
          break
        case 'response.refusal.done':
          refusal = data.refusal ?? refusal
          result.refusal = { explanation: refusal || null }
          break
        case 'response.completed':
        case 'response.incomplete': {
          finished = true
          const usage = data.response?.usage
          result.inputTokens = usage?.input_tokens
          result.outputTokens = usage?.output_tokens
          result.stopReason = data.type === 'response.completed' ? 'completed' : 'incomplete'
          if (data.type === 'response.incomplete') result.notice = incompleteNotice(data.response?.incomplete_details?.reason ?? undefined)
          break
        }
        case 'response.failed':
          throw providerError(provider, data.response?.error ?? data.error)
        case 'error':
          throw providerError(provider, data.error ?? { code: data.code, message: data.message, param: data.param })
      }
    }
  } catch (err) {
    if (isAbortError(err) || request.signal.aborted) throw abortError()
    throw err
  }
  if (!finished) throw new ProviderError(`The connection closed before ${provider.name} finished the reply.`)
  return result
}
