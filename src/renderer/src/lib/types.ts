export type ProviderKind = 'anthropic' | 'openai' | 'demo'
export type OpenAIProtocol = 'chat-completions' | 'responses'

export interface ModelInfo {
  id: string
  label?: string
  /** Hidden models stay configured but are left out of the model picker. */
  hidden?: boolean
  /** Added by hand rather than fetched from the provider. */
  custom?: boolean
  maxOutput?: number
  contextWindow?: number
  /** Anthropic capability flags reported by the Models API. */
  adaptiveThinking?: boolean
  effort?: boolean
}

export type Effort = '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type MaxTokensParam = 'none' | 'max_tokens' | 'max_completion_tokens'

export interface ProviderConfig {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  enabled: boolean
  requiresKey: boolean
  models: ModelInfo[]
  presetId?: string
  /** OpenAI-compatible wire protocol. Defaults to Chat Completions for older saved providers. */
  protocol?: OpenAIProtocol
  /** Explicit opt-in: image attachments are rejected for providers that do not support them. */
  supportsImages?: boolean
  /** OpenAI-compatible: which field carries the output token limit. */
  maxTokensParam?: MaxTokensParam
  /** OpenAI-compatible: ask for token usage at the end of the stream. */
  includeUsage?: boolean
  /** Regex applied to fetched model ids. */
  modelFilter?: string
  /** Anthropic: show summarized reasoning for models that support it. */
  thinking?: boolean
  /** Anthropic: output_config.effort, '' means the model default. */
  effort?: Effort
  /** Anthropic: let the API retry on a fallback model when a request is declined. */
  refusalFallback?: boolean
}

export interface ModelRef {
  providerId: string
  modelId: string
}

export interface Participant {
  id: string
  providerId: string
  modelId: string
  name: string
  color: string
  /** Extra instructions for this participant only. */
  systemPrompt?: string
  /** Reasoning effort for this lane only; empty means the model default. */
  effort?: Effort
}

export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export type Attachment =
  | {
      id: string
      name: string
      kind: 'image'
      mimeType: ImageMimeType
      dataUrl: string
      size: number
    }
  | {
      id: string
      name: string
      kind: 'text'
      mimeType: string
      text: string
      size: number
    }

export type MessageStatus = 'streaming' | 'done' | 'error' | 'stopped' | 'refused'

export interface MessageMetrics {
  firstTokenMs?: number
  totalMs?: number
  inputTokens?: number
  outputTokens?: number
  /** Set when a different model produced the answer (refusal fallback). */
  servedBy?: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  attachments?: Attachment[]
  participantId?: string
  /** Snapshot of the model that wrote an assistant message. */
  model?: ModelRef & { label: string }
  status?: MessageStatus
  error?: string
  /** Machine-readable provider error used to offer the right fix. */
  errorCode?: string
  /** Legacy mixed-context reply retained for display but never sent as independent history. */
  excludeFromContext?: boolean
  /** Informational note shown under the message (truncation, fallback...). */
  notice?: string
  reasoning?: string
  metrics?: MessageMetrics
  /** A broadcast prompt and every reply to it share this id across sessions. */
  broadcastId?: string
  starred?: boolean
}

/** One model lane. Its message history is never shared with another lane. */
export interface Session {
  id: string
  conversationId: string
  participants: Participant[]
  messages: Message[]
  systemPrompt?: string
  createdAt: number
  updatedAt: number
  /** Persisted so New Chat and restart retain this lane's broadcast choice. */
  broadcastExcluded?: boolean
}

/** One sidebar entry containing every model lane in a comparison. */
export interface Conversation {
  id: string
  title: string
  sessionIds: string[]
  createdAt: number
  updatedAt: number
  pinned?: boolean
  titleEdited?: boolean
}

export type Theme = 'system' | 'light' | 'dark'
export type FontPreset = 'source-han' | 'original'

export interface FeatureFlags {
  /** Send one prompt to every selected pane. */
  broadcast: boolean
  /** Side-by-side comparison of the replies to a broadcast. */
  compare: boolean
  /** Simulated models that need no API key. */
  demoProvider: boolean
}

export interface Settings {
  theme: Theme
  fontPreset: FontPreset
  sendOnEnter: boolean
  showMetrics: boolean
  defaultModel?: ModelRef
  defaultSystemPrompt: string
  /** null leaves sampling to the provider. */
  temperature: number | null
  maxOutputTokens: number
  features: FeatureFlags
}

export type SettingsTab = 'providers' | 'features' | 'general' | 'data' | 'about'
