// Sends prompts to independent model lanes and streams replies into the store.
import { findModel, flushPersist, providerProblem, useStore } from '../store'
import { isAbortError } from './http'
import { newId } from './platform'
import { autoTitle as titleFromText, chatTurns, estimateTokens, systemPromptFor } from './prompt'
import { adapterFor } from './providers'
import { DEMO_COMPARE_PROMPT } from './providers/demo'
import { DEMO_MODELS, DEMO_PROVIDER_ID } from './providers/presets'
import { ProviderError, type ChatResult } from './providers/types'
import type { Attachment, Participant } from './types'

const controllers = new Map<string, AbortController>()
const store = () => useStore.getState()

export function isRunning(sessionId: string): boolean {
  return controllers.has(sessionId)
}

function begin(sessionId: string): AbortController {
  const controller = new AbortController()
  controllers.set(sessionId, controller)
  store().setRunning(sessionId, true)
  return controller
}

function end(sessionId: string, controller: AbortController) {
  if (controllers.get(sessionId) === controller) {
    controllers.delete(sessionId)
    store().setRunning(sessionId, false)
  }
  flushPersist()
}

export function stop(sessionId: string) {
  controllers.get(sessionId)?.abort()
}

export function stopAll() {
  for (const controller of controllers.values()) controller.abort()
}

/** Sends one prompt and attachment snapshot to every selected lane. */
export function sendPrompt(text: string, sessionIds: string[], attachments: Attachment[] = []): void {
  const prompt = text.trim()
  if (!prompt && attachments.length === 0) return
  const state = store()
  const targets = sessionIds.filter((id) => state.sessions[id] && !controllers.has(id))
  if (targets.length === 0) return
  const broadcastId = targets.length > 1 ? newId() : undefined
  const title = prompt || (attachments[0] ? titleFromText(attachments[0].name) : '新对话')
  for (const id of targets) {
    const userMessageId = newId()
    state.requestScrollAnchor(id, userMessageId)
    state.addMessage(id, {
      id: userMessageId,
      role: 'user',
      content: prompt,
      createdAt: Date.now(),
      attachments: attachments.length ? attachments : undefined,
      broadcastId,
    })
    state.autoTitle(id, title)
    void respond(id, broadcastId)
  }
}

/** Throws away a reply (and everything after it) and asks for it again. */
export function regenerate(sessionId: string, messageId: string) {
  if (controllers.has(sessionId)) return
  const session = store().sessions[sessionId]
  const messageIndex = session?.messages.findIndex((m) => m.id === messageId) ?? -1
  const message = messageIndex >= 0 ? session?.messages[messageIndex] : undefined
  if (!session || !message || message.role !== 'assistant') return
  const userMessage = session.messages.slice(0, messageIndex).reverse().find((m) => m.role === 'user')
  if (userMessage) store().requestScrollAnchor(sessionId, userMessage.id)
  store().truncateFrom(sessionId, messageId)
  void respond(sessionId, message.broadcastId)
}

/** Replaces a user message (dropping what came after it) and sends the new text with the same attachments. */
export function editAndResend(sessionId: string, messageId: string, text: string) {
  const prompt = text.trim()
  if (controllers.has(sessionId)) return
  const session = store().sessions[sessionId]
  const message = session?.messages.find((m) => m.id === messageId)
  if (!session || !message || message.role !== 'user' || (!prompt && !message.attachments?.length)) return
  const userMessageId = newId()
  store().requestScrollAnchor(sessionId, userMessageId)
  store().truncateFrom(sessionId, messageId)
  store().addMessage(sessionId, {
    id: userMessageId,
    role: 'user',
    content: prompt,
    createdAt: Date.now(),
    attachments: message.attachments,
    broadcastId: message.broadcastId,
  })
  void respond(sessionId, message.broadcastId)
}

async function respond(sessionId: string, broadcastId?: string) {
  const controller = begin(sessionId)
  try {
    const session = store().sessions[sessionId]
    const participant = session?.participants[0]
    if (session && participant) await generate(sessionId, participant, controller.signal, broadcastId)
  } finally {
    end(sessionId, controller)
  }
}

/** Batches streamed text so the UI re-renders at most every 40 ms. */
class DeltaBuffer {
  private text = ''
  private reasoning = ''
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly sessionId: string, private readonly messageId: string) {}

  push(text: string, reasoning: string) {
    this.text += text
    this.reasoning += reasoning
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 40)
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.text && !this.reasoning) return
    store().appendToMessage(this.sessionId, this.messageId, this.text, this.reasoning)
    this.text = ''
    this.reasoning = ''
  }
}

function refusalNotice(refusal: NonNullable<ChatResult['refusal']>): string {
  const category = refusal.category ? `（${refusal.category.replace(/_/g, ' ')}）` : ''
  return `模型拒绝回答${category}。${refusal.explanation ? refusal.explanation : ''}`
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name
  return String(err)
}

async function generate(sessionId: string, participant: Participant, signal: AbortSignal, broadcastId?: string) {
  const state = store()
  const session = state.sessions[sessionId]
  if (!session) return
  const provider = state.providers.find((p) => p.id === participant.providerId)
  const history = session.messages
  const messageId = newId()
  state.addMessage(sessionId, {
    id: messageId,
    role: 'assistant',
    content: '',
    createdAt: Date.now(),
    participantId: participant.id,
    model: { providerId: participant.providerId, modelId: participant.modelId, label: participant.name },
    status: 'streaming',
    broadcastId,
  })

  const problem = providerProblem(state, provider)
  if (problem || !provider) {
    store().patchMessage(sessionId, messageId, { status: 'error', error: problem ?? '未知服务商。' })
    return
  }
  const hasImages = history.some((m) => m.attachments?.some((a) => a.kind === 'image'))
  if (hasImages && !provider.supportsImages) {
    store().patchMessage(sessionId, messageId, {
      status: 'error',
      error: `${provider.name} 未启用图像输入。仅当此模型支持图像时才启用“支持图像输入”；附件尚未发送。`,
    })
    return
  }

  const buffer = new DeltaBuffer(sessionId, messageId)
  const started = performance.now()
  let firstTokenMs: number | undefined
  const markFirst = () => {
    if (firstTokenMs === undefined) firstTokenMs = performance.now() - started
  }

  try {
    const result = await adapterFor(provider.kind).stream(
      {
        provider,
        model: findModel(provider, participant.modelId),
        system: systemPromptFor(session, participant, state.settings),
        messages: chatTurns(history),
        temperature: state.settings.temperature,
        maxOutputTokens: state.settings.maxOutputTokens,
        effort: participant.effort,
        signal,
      },
      {
        onText: (delta) => {
          markFirst()
          buffer.push(delta, '')
        },
        onReasoning: (delta) => {
          markFirst()
          buffer.push('', delta)
        },
      },
    )
    buffer.flush()
    const totalMs = performance.now() - started
    store().patchMessage(sessionId, messageId, (m) => ({
      status: result.refusal ? 'refused' : 'done',
      notice: result.refusal ? refusalNotice(result.refusal) : result.notice,
      metrics: {
        firstTokenMs,
        totalMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens ?? estimateTokens(m.content),
        servedBy: result.servedBy,
      },
    }))
  } catch (err) {
    buffer.flush()
    const totalMs = performance.now() - started
    if (signal.aborted || isAbortError(err)) {
      store().patchMessage(sessionId, messageId, { status: 'stopped', metrics: { firstTokenMs, totalMs } })
    } else {
      console.error(err)
      store().patchMessage(sessionId, messageId, {
        status: 'error',
        error: describeError(err),
        errorCode: err instanceof ProviderError ? err.code : undefined,
        metrics: { firstTokenMs, totalMs },
      })
    }
  }
}

/** Opens a local, deterministic-configuration demo without any network request. */
export function startDemo() {
  const state = store()
  state.updateFeatures({ demoProvider: true, broadcast: true, compare: true })
  const refs = DEMO_MODELS.map((m) => ({ providerId: DEMO_PROVIDER_ID, modelId: m.id }))
  const conversationId = state.createConversation(refs)
  const ids = store().conversations[conversationId].sessionIds
  sendPrompt(DEMO_COMPARE_PROMPT, ids)
}
