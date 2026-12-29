import type { ModelInfo, ProviderConfig, ProviderKind } from '../types'

export interface ProviderPreset {
  id: string
  name: string
  kind: ProviderKind
  baseUrl: string
  requiresKey: boolean
  description: string
  keyUrl?: string
  /** Whether the provider accepts requests straight from a web page (CORS). */
  browserSupport: 'yes' | 'unknown' | 'no'
  defaults?: Partial<ProviderConfig>
  models?: ModelInfo[]
  /** Built-in presets are added on first run. */
  builtIn?: boolean
}

export const DEMO_PROVIDER_ID = 'demo'

const CLAUDE_MODELS: ModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', maxOutput: 128000, adaptiveThinking: true, effort: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', maxOutput: 128000, adaptiveThinking: true, effort: true },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', maxOutput: 64000, adaptiveThinking: false, effort: false },
  { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', maxOutput: 128000, adaptiveThinking: true, effort: true },
]

export const PRESETS: ProviderPreset[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    requiresKey: true,
    description: '通过 Anthropic API 使用 Claude 模型。',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    browserSupport: 'yes',
    defaults: { thinking: true, effort: '', refusalFallback: true, supportsImages: true },
    models: CLAUDE_MODELS,
    builtIn: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    description: '通过 OpenAI API 使用 GPT 和 o 系列模型。',
    keyUrl: 'https://platform.openai.com/api-keys',
    browserSupport: 'yes',
    defaults: {
      includeUsage: true,
      maxTokensParam: 'none',
      protocol: 'chat-completions',
      supportsImages: true,
      modelFilter: '^(?!.*(audio|realtime|transcribe|tts|image|embedding|moderation|search|instruct|codex))(gpt-|o\\d|chatgpt-)',
    },
    builtIn: true,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
    description: '通过 Google 的 OpenAI 兼容接口使用 Gemini 模型。',
    keyUrl: 'https://aistudio.google.com/apikey',
    browserSupport: 'unknown',
    defaults: {
      includeUsage: true,
      maxTokensParam: 'none',
      protocol: 'chat-completions',
      supportsImages: true,
      modelFilter: '^(?!.*(embedding|tts|image|aqa|imagen|veo))gemini',
    },
    builtIn: true,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    description: '使用一个 API Key 调用多家厂商的数百种模型。',
    keyUrl: 'https://openrouter.ai/keys',
    browserSupport: 'yes',
    defaults: { includeUsage: true, maxTokensParam: 'none' },
  },
  {
    id: 'groq',
    name: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
    description: '高速运行开放权重模型。',
    keyUrl: 'https://console.groq.com/keys',
    browserSupport: 'unknown',
    defaults: { includeUsage: true, maxTokensParam: 'none' },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    description: 'DeepSeek 对话与推理模型。',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    browserSupport: 'unknown',
    defaults: { includeUsage: true, maxTokensParam: 'none' },
  },
  {
    id: 'mistral',
    name: 'Mistral',
    kind: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    requiresKey: true,
    description: 'Mistral 与 Codestral 模型。',
    keyUrl: 'https://console.mistral.ai/api-keys',
    browserSupport: 'unknown',
    defaults: { includeUsage: false, maxTokensParam: 'none' },
  },
  {
    id: 'xai',
    name: 'xAI',
    kind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    requiresKey: true,
    description: 'Grok 模型。',
    keyUrl: 'https://console.x.ai',
    browserSupport: 'unknown',
    defaults: { includeUsage: true, maxTokensParam: 'none' },
  },
  {
    id: 'together',
    name: 'Together AI',
    kind: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    requiresKey: true,
    description: '由 Together 托管的开放权重模型。',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    browserSupport: 'unknown',
    defaults: { includeUsage: false, maxTokensParam: 'none' },
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
    description: '使用 Ollama 运行本机模型。',
    browserSupport: 'no',
    defaults: { includeUsage: false, maxTokensParam: 'none' },
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地）',
    kind: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    requiresKey: false,
    description: '使用 LM Studio 本地服务提供的模型。',
    browserSupport: 'no',
    defaults: { includeUsage: false, maxTokensParam: 'none' },
  },
  {
    id: 'custom-openai',
    name: '自定义（OpenAI 兼容）',
    kind: 'openai',
    baseUrl: '',
    requiresKey: true,
    description: '任何兼容 OpenAI Chat Completions 或 Responses API 的服务。',
    browserSupport: 'unknown',
    defaults: { includeUsage: false, maxTokensParam: 'none', protocol: 'chat-completions', supportsImages: false },
  },
  {
    id: 'custom-anthropic',
    name: '自定义（Anthropic 兼容）',
    kind: 'anthropic',
    baseUrl: '',
    requiresKey: true,
    description: '兼容 Anthropic Messages API 的代理或网关。',
    browserSupport: 'unknown',
    defaults: { thinking: true, effort: '', refusalFallback: false },
  },
]

export const DEMO_MODELS: ModelInfo[] = [
  { id: 'demo-concise', label: '演示 · 简洁型' },
  { id: 'demo-thorough', label: '演示 · 详尽型' },
  { id: 'demo-skeptic', label: '演示 · 审慎型' },
]

export function demoProvider(): ProviderConfig {
  return {
    id: DEMO_PROVIDER_ID,
    name: '演示（本地模拟）',
    kind: 'demo',
    baseUrl: '',
    enabled: true,
    requiresKey: false,
    models: DEMO_MODELS,
    presetId: 'demo',
  }
}

export function providerFromPreset(preset: ProviderPreset, id: string): ProviderConfig {
  return {
    id,
    name: preset.name,
    kind: preset.kind,
    baseUrl: preset.baseUrl,
    enabled: true,
    requiresKey: preset.requiresKey,
    models: preset.models ? preset.models.map((m) => ({ ...m })) : [],
    presetId: preset.id,
    ...preset.defaults,
  }
}

/** Presets offered in Settings. */
export function availablePresets(): ProviderPreset[] {
  return PRESETS
}

export function defaultProviders(): ProviderConfig[] {
  return availablePresets()
    .filter((p) => p.builtIn)
    .map((p) => providerFromPreset(p, p.id))
}

export function presetFor(provider: ProviderConfig): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === provider.presetId)
}

/** Colors that make each provider recognizable in mixed views. */
const PROVIDER_COLORS: Record<string, string> = {
  anthropic: '#d97757',
  openai: '#10a37f',
  gemini: '#4285f4',
  openrouter: '#7c5cff',
  groq: '#f55036',
  deepseek: '#4d6bfe',
  mistral: '#fa520f',
  xai: '#9ca3af',
  together: '#0f6fff',
  ollama: '#a3a3a3',
  lmstudio: '#6366f1',
}

const DEMO_COLORS: Record<string, string> = {
  'demo-concise': '#14b8a6',
  'demo-thorough': '#8b5cf6',
  'demo-skeptic': '#f59e0b',
}

export const PALETTE = ['#d97757', '#10a37f', '#4285f4', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#ef4444', '#6366f1']

export function colorFor(provider: ProviderConfig | undefined, modelId: string, taken: string[] = []): string {
  const preferred = DEMO_COLORS[modelId] ?? (provider?.presetId ? PROVIDER_COLORS[provider.presetId] : undefined)
  if (preferred && !taken.includes(preferred)) return preferred
  return PALETTE.find((c) => !taken.includes(c)) ?? preferred ?? PALETTE[taken.length % PALETTE.length]
}
