import { useMemo } from 'react'
import { del as idbDel, get as idbGet, set as idbSet } from 'idb-keyval'
import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import { listSavedKeys, removeKey } from '../lib/keys'
import { newId } from '../lib/platform'
import { autoTitle } from '../lib/prompt'
import { DEMO_MODELS, DEMO_PROVIDER_ID, PRESETS, colorFor, defaultProviders, demoProvider, providerFromPreset } from '../lib/providers/presets'
import type {
  Conversation,
  FeatureFlags,
  Message,
  ModelInfo,
  ModelRef,
  Participant,
  ProviderConfig,
  Session,
  Settings,
  SettingsTab,
} from '../lib/types'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  fontPreset: 'source-han',
  sendOnEnter: true,
  showMetrics: true,
  defaultModel: undefined,
  defaultSystemPrompt: '',
  temperature: null,
  maxOutputTokens: 64000,
  features: { broadcast: true, compare: true, demoProvider: true },
}

export const MAX_PANES = 6
const EMPTY_IDS: string[] = []

interface PersistedState {
  conversations: Record<string, Conversation>
  sessions: Record<string, Session>
  providers: ProviderConfig[]
  settings: Settings
  activeConversationId: string | null
  focusedPane: string | null
  sidebarOpen: boolean
}

export interface AppState extends PersistedState {
  hydrated: boolean
  /** Provider id -> normalized base URL its saved key is locked to. Not persisted. */
  savedKeys: Record<string, string>
  running: Record<string, boolean>
  scrollAnchors: Record<string, { messageId: string; requestId: string }>
  settingsOpen: boolean
  settingsTab: SettingsTab
  settingsProviderId: string | null
  compareBroadcastId: string | null
  newCompareOpen: boolean

  finishHydration(): Promise<void>
  refreshKeys(): Promise<void>

  /** Creates a comparison from selected models, or one default lane. */
  createConversation(models?: ModelRef[]): string
  /** Clones the current lane configuration into an empty conversation. */
  newChat(): string
  addLane(ref: ModelRef): string
  updateConversation(id: string, patch: Partial<Conversation>): void
  deleteConversation(id: string): void
  renameConversation(id: string, title: string): void
  openConversation(id: string): void

  updateSession(id: string, patch: Partial<Session>): void
  setChatModel(sessionId: string, ref: ModelRef): void
  closeLane(sessionId: string): void
  focusPane(id: string): void
  toggleTarget(id: string): void
  setRunning(id: string, running: boolean): void
  requestScrollAnchor(sessionId: string, messageId: string): void
  clearScrollAnchor(sessionId: string, requestId: string): void

  addMessage(sessionId: string, message: Message): void
  patchMessage(sessionId: string, messageId: string, patch: Partial<Message> | ((m: Message) => Partial<Message>)): void
  appendToMessage(sessionId: string, messageId: string, text: string, reasoning: string): void
  truncateFrom(sessionId: string, messageId: string): void
  autoTitle(sessionId: string, text: string): void

  addProvider(presetId: string): string
  updateProvider(id: string, patch: Partial<ProviderConfig>): void
  removeProvider(id: string): void
  setProviderModels(id: string, models: ModelInfo[]): void

  updateSettings(patch: Partial<Settings>): void
  updateFeatures(patch: Partial<FeatureFlags>): void
  resetSettings(): void

  openSettings(tab?: SettingsTab, providerId?: string): void
  closeSettings(): void
  openCompare(broadcastId: string): void
  closeCompare(): void
  setNewCompareOpen(open: boolean): void
  toggleSidebar(): void

  importSnapshot(sessions: Session[], providers?: ProviderConfig[], conversations?: Conversation[]): number
  deleteAllConversations(): void
}

export type ReadinessState = Pick<AppState, 'savedKeys' | 'settings'>

export function providerReady(state: ReadinessState, provider: ProviderConfig | undefined): boolean {
  return providerProblem(state, provider) === null
}

/** Why a provider cannot be used right now, or null when it can. */
export function providerProblem(state: ReadinessState, provider: ProviderConfig | undefined): string | null {
  if (!provider) return '此模型所属的服务商已被移除，请选择其他模型。'
  if (!provider.enabled) return `${provider.name} 已在“设置 → 服务商”中停用。`
  if (provider.kind === 'demo') return state.settings.features.demoProvider ? null : '演示服务商已在“设置 → 功能”中停用。'
  if (!provider.baseUrl) return `请在“设置 → 服务商”中为 ${provider.name} 设置 Base URL。`
  if (provider.requiresKey && !(provider.id in state.savedKeys)) return `请在“设置 → 服务商”中为 ${provider.name} 添加 API Key。`
  return null
}

export function findModel(provider: ProviderConfig | undefined, modelId: string): ModelInfo {
  return provider?.models.find((m) => m.id === modelId) ?? { id: modelId }
}

export function modelLabel(provider: ProviderConfig | undefined, modelId: string): string {
  return provider?.models.find((m) => m.id === modelId)?.label ?? modelId
}

export function effectiveFeatures(settings: Settings): FeatureFlags {
  return { ...settings.features, compare: settings.features.broadcast && settings.features.compare }
}

export function useFeatures(): FeatureFlags {
  const settings = useStore((s) => s.settings)
  return useMemo(() => effectiveFeatures(settings), [settings])
}

export function useActiveSessionIds(): string[] {
  return useStore((s) => s.conversations[s.activeConversationId ?? '']?.sessionIds ?? EMPTY_IDS)
}

export function defaultModelRef(state: ReadinessState & Pick<AppState, 'providers'>): ModelRef | undefined {
  const wanted = state.settings.defaultModel
  if (wanted) {
    const provider = state.providers.find((p) => p.id === wanted.providerId)
    if (providerReady(state, provider)) return wanted
  }
  const ready = state.providers.filter((p) => providerReady(state, p))
  const ordered = [...ready.filter((p) => p.kind !== 'demo'), ...ready.filter((p) => p.kind === 'demo')]
  for (const provider of ordered) {
    const model = provider.models.find((m) => !m.hidden)
    if (model) return { providerId: provider.id, modelId: model.id }
  }
  return undefined
}

function uniqueName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base
  for (let i = 2; ; i++) {
    const candidate = `${base} ${i}`
    if (!taken.includes(candidate)) return candidate
  }
}

export function makeParticipant(providers: ProviderConfig[], ref: ModelRef, existing: Participant[]): Participant {
  const provider = providers.find((p) => p.id === ref.providerId)
  return {
    id: newId(),
    providerId: ref.providerId,
    modelId: ref.modelId,
    name: uniqueName(modelLabel(provider, ref.modelId), existing.map((p) => p.name)),
    color: colorFor(provider, ref.modelId, existing.map((p) => p.color)),
  }
}

const DATED_SNAPSHOT = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/

function mergeModels(current: ModelInfo[], fetched: ModelInfo[]): ModelInfo[] {
  const previous = new Map(current.map((m) => [m.id, m]))
  const merged = fetched.map((m) => {
    const old = previous.get(m.id)
    const hidden = old ? old.hidden : DATED_SNAPSHOT.test(m.id) && fetched.length > 8
    return { ...m, hidden }
  })
  const custom = current.filter((m) => m.custom && !fetched.some((f) => f.id === m.id))
  return [...merged, ...custom]
}

interface LaneDraft {
  participants: Participant[]
  systemPrompt?: string
  broadcastExcluded?: boolean
}

function buildConversation(drafts: LaneDraft[]): { conversation: Conversation; sessions: Record<string, Session> } {
  const now = Date.now()
  const conversation: Conversation = {
    id: newId(),
    title: '新对话',
    sessionIds: [],
    createdAt: now,
    updatedAt: now,
  }
  const sessions: Record<string, Session> = {}
  for (const draft of drafts.slice(0, MAX_PANES)) {
    const id = newId()
    conversation.sessionIds.push(id)
    sessions[id] = {
      id,
      conversationId: conversation.id,
      participants: draft.participants,
      messages: [],
      systemPrompt: draft.systemPrompt,
      broadcastExcluded: draft.broadcastExcluded,
      createdAt: now,
      updatedAt: now,
    }
  }
  return { conversation, sessions }
}

function defaultDraft(state: ReadinessState & Pick<AppState, 'providers'>): LaneDraft[] {
  const ref = defaultModelRef(state)
  return [{ participants: ref ? [makeParticipant(state.providers, ref, [])] : [] }]
}

function conversationIsEmpty(state: Pick<AppState, 'sessions'>, conversation: Conversation): boolean {
  return conversation.sessionIds.every((id) => (state.sessions[id]?.messages.length ?? 0) === 0)
}

// IndexedDB writes are batched while streaming and flushed before hiding/closing.
let pending: { name: string; value: StorageValue<PersistedState> } | null = null
let timer: ReturnType<typeof setTimeout> | null = null
const writes = new Set<Promise<void>>()

export function flushPersist() {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (!pending) return
  const { name, value } = pending
  pending = null
  const write = idbSet(name, value)
  writes.add(write)
  void write.then(
    () => writes.delete(write),
    (err: unknown) => {
      writes.delete(write)
      console.error('Could not save Parallax data', err)
    },
  )
}

/** Flush and await every queued or in-flight write before replacing app files. */
export async function flushPersistForUpdate(): Promise<void> {
  for (;;) {
    flushPersist()
    if (writes.size === 0) return
    await Promise.all(Array.from(writes))
  }
}

const storage: PersistStorage<PersistedState> = {
  getItem: async (name) => (await idbGet<StorageValue<PersistedState>>(name)) ?? null,
  setItem: (name, value) => {
    pending = { name, value }
    if (!timer) timer = setTimeout(flushPersist, 500)
  },
  removeItem: (name) => idbDel(name),
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushPersist)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPersist()
  })
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      conversations: {},
      sessions: {},
      providers: [],
      settings: DEFAULT_SETTINGS,
      activeConversationId: null,
      focusedPane: null,
      sidebarOpen: true,

      hydrated: false,
      savedKeys: {},
      running: {},
      scrollAnchors: {},
      settingsOpen: false,
      settingsTab: 'providers',
      settingsProviderId: null,
      compareBroadcastId: null,
      newCompareOpen: false,

      async finishHydration() {
        const state = get()
        let providers = state.providers.length
          ? state.providers.filter((p) => (p.kind as string) !== 'chatgpt')
          : defaultProviders()
        if (!providers.some((p) => p.id === DEMO_PROVIDER_ID)) providers = [...providers, demoProvider()]
        providers = providers.map((provider) => {
          if (provider.kind !== 'demo') return provider
          return {
            ...provider,
            name: demoProvider().name,
            models: provider.models.map((model) => {
              const label = DEMO_MODELS.find((demo) => demo.id === model.id)?.label
              return label ? { ...model, label } : model
            }),
          }
        })
        const settings: Settings = {
          theme: state.settings.theme,
          fontPreset: state.settings.fontPreset === 'original' ? 'original' : DEFAULT_SETTINGS.fontPreset,
          sendOnEnter: state.settings.sendOnEnter,
          showMetrics: state.settings.showMetrics,
          defaultModel: state.settings.defaultModel,
          defaultSystemPrompt: state.settings.defaultSystemPrompt,
          temperature: state.settings.temperature,
          maxOutputTokens: state.settings.maxOutputTokens,
          features: {
            broadcast: state.settings.features?.broadcast ?? true,
            compare: state.settings.features?.compare ?? true,
            demoProvider: state.settings.features?.demoProvider ?? true,
          },
        }

        const conversations: Record<string, Conversation> = {}
        for (const conversation of Object.values(state.conversations ?? {})) {
          if (conversation && typeof conversation.id === 'string' && Array.isArray(conversation.sessionIds)) {
            conversations[conversation.id] = { ...conversation, sessionIds: [...conversation.sessionIds] }
          }
        }
        const sessions: Record<string, Session> = {}
        const legacyConversations = new Map<string, string>()
        for (const original of Object.values(state.sessions)) {
          const legacy = original as Session & { title?: string; titleEdited?: boolean; pinned?: boolean; kind?: string }
          const broadcastIds = [...new Set(original.messages.map((m) => m.broadcastId).filter((id): id is string => !!id))]
          let conversationId: string | undefined = original.conversationId
          if (!conversationId || !conversations[conversationId]) {
            conversationId = broadcastIds.map((id) => legacyConversations.get(id)).find((id): id is string => !!id)
          }
          if (!conversationId || !conversations[conversationId]) {
            conversationId = newId()
            conversations[conversationId] = {
              id: conversationId,
              title: legacy.title || '新对话',
              titleEdited: legacy.titleEdited,
              pinned: legacy.pinned,
              sessionIds: [],
              createdAt: original.createdAt,
              updatedAt: original.updatedAt,
            }
          }
          if (!conversations[conversationId].sessionIds.includes(original.id)) {
            conversations[conversationId].sessionIds.push(original.id)
          }
          for (const id of broadcastIds) legacyConversations.set(id, conversationId)
          const firstParticipant = original.participants[0]?.id
          sessions[original.id] = {
            ...original,
            conversationId,
            participants: original.participants.slice(0, 1).map((participant) => {
              const label =
                participant.providerId === DEMO_PROVIDER_ID
                  ? DEMO_MODELS.find((demo) => demo.id === participant.modelId)?.label
                  : undefined
              if (!label) return participant
              const suffix = / (\d+)$/.exec(participant.name)?.[1]
              return { ...participant, name: suffix ? `${label} ${suffix}` : label }
            }),
            messages: original.messages.map((m) => {
              const label =
                m.model?.providerId === DEMO_PROVIDER_ID ? DEMO_MODELS.find((demo) => demo.id === m.model?.modelId)?.label : undefined
              return {
                ...m,
                model: m.model && label ? { ...m.model, label } : m.model,
                status: m.status === 'streaming' ? 'stopped' : m.status,
                excludeFromContext:
                  m.excludeFromContext || (legacy.kind === 'group' && m.role === 'assistant' && m.participantId !== firstParticipant),
              }
            }),
          }
        }
        for (const [id, conversation] of Object.entries(conversations)) {
          conversation.sessionIds = conversation.sessionIds.filter((sessionId) => sessions[sessionId]?.conversationId === id)
          if (!conversation.sessionIds.length) delete conversations[id]
        }

        const legacy = state as unknown as { panes?: string[] }
        const preferredPane = state.focusedPane ?? legacy.panes?.[0]
        let activeConversationId = state.activeConversationId && conversations[state.activeConversationId] ? state.activeConversationId : null
        if (!activeConversationId && preferredPane) {
          activeConversationId = sessions[preferredPane]?.conversationId ?? null
        }
        const available = Object.values(conversations)
        activeConversationId ??= (available.find((c) => !conversationIsEmpty({ sessions }, c)) ?? available[0])?.id ?? null

        for (const [id, conversation] of Object.entries(conversations)) {
          if (id !== activeConversationId && conversationIsEmpty({ sessions }, conversation)) {
            for (const sessionId of conversation.sessionIds) delete sessions[sessionId]
            delete conversations[id]
          }
        }

        set({ providers, settings, sessions, conversations, activeConversationId })
        try {
          set({ savedKeys: await listSavedKeys() })
        } catch (err) {
          console.error('Could not read saved credentials', err)
        }
        if (!activeConversationId) get().createConversation()
        else {
          const ids = conversations[activeConversationId]?.sessionIds ?? []
          set({ focusedPane: preferredPane && ids.includes(preferredPane) ? preferredPane : (ids[0] ?? null) })
        }
        set({ hydrated: true })
      },

      async refreshKeys() {
        try {
          set({ savedKeys: await listSavedKeys() })
        } catch (err) {
          console.error('Could not read saved API keys', err)
          return
        }
        adoptRealModel()
      },

      createConversation(models) {
        const state = get()
        const refs = models?.length ? models.slice(0, MAX_PANES) : defaultModelRef(state) ? [defaultModelRef(state)!] : []
        const participants: Participant[] = []
        const drafts = refs.map((ref) => {
          const participant = makeParticipant(state.providers, ref, participants)
          participants.push(participant)
          return { participants: [participant] }
        })
        const built = buildConversation(drafts.length ? drafts : defaultDraft(state))
        set((s) => {
          const nextSessions = { ...s.sessions, ...built.sessions }
          const nextConversations = { ...s.conversations, [built.conversation.id]: built.conversation }
          const previous = s.conversations[s.activeConversationId ?? '']
          if (previous && conversationIsEmpty(s, previous)) {
            delete nextConversations[previous.id]
            for (const id of previous.sessionIds) delete nextSessions[id]
          }
          return {
            sessions: nextSessions,
            conversations: nextConversations,
            activeConversationId: built.conversation.id,
            focusedPane: built.conversation.sessionIds[0] ?? null,
          }
        })
        return built.conversation.id
      },

      newChat() {
        const state = get()
        const current = state.conversations[state.activeConversationId ?? '']
        const drafts = current
          ? current.sessionIds.map((id) => state.sessions[id]).filter((s): s is Session => !!s).map((session) => ({
              participants: session.participants.map((p) => ({ ...p, id: newId() })),
              systemPrompt: session.systemPrompt,
              broadcastExcluded: session.broadcastExcluded,
            }))
          : []
        const built = buildConversation(drafts.length ? drafts : defaultDraft(state))
        set((s) => {
          const nextSessions = { ...s.sessions, ...built.sessions }
          const nextConversations = { ...s.conversations, [built.conversation.id]: built.conversation }
          if (current && conversationIsEmpty(s, current)) {
            delete nextConversations[current.id]
            for (const id of current.sessionIds) delete nextSessions[id]
          }
          return {
            sessions: nextSessions,
            conversations: nextConversations,
            activeConversationId: built.conversation.id,
            focusedPane: built.conversation.sessionIds[0] ?? null,
          }
        })
        return built.conversation.id
      },

      addLane(ref) {
        const state = get()
        const conversation = state.conversations[state.activeConversationId ?? '']
        if (!conversation) return get().createConversation([ref])
        if (conversation.sessionIds.length >= MAX_PANES) throw new Error(`每个对话最多可包含 ${MAX_PANES} 个模型。`)
        const participant = makeParticipant(state.providers, ref, conversation.sessionIds.flatMap((id) => state.sessions[id]?.participants ?? []))
        const built = buildConversation([{ participants: [participant] }])
        const session = Object.values(built.sessions)[0]
        session.conversationId = conversation.id
        set((s) => ({
          sessions: { ...s.sessions, [session.id]: session },
          conversations: {
            ...s.conversations,
            [conversation.id]: { ...conversation, sessionIds: [...conversation.sessionIds, session.id], updatedAt: Date.now() },
          },
          focusedPane: session.id,
        }))
        return session.id
      },

      updateConversation(id, patch) {
        set((s) =>
          s.conversations[id]
            ? { conversations: { ...s.conversations, [id]: { ...s.conversations[id], ...patch, id, updatedAt: Date.now() } } }
            : {},
        )
      },

      deleteConversation(id) {
        set((s) => {
          const conversation = s.conversations[id]
          if (!conversation) return {}
          const sessions = { ...s.sessions }
          for (const sessionId of conversation.sessionIds) delete sessions[sessionId]
          const conversations = { ...s.conversations }
          delete conversations[id]
          const next = Object.values(conversations).sort((a, b) => b.updatedAt - a.updatedAt)[0]
          return {
            sessions,
            conversations,
            activeConversationId: s.activeConversationId === id ? (next?.id ?? null) : s.activeConversationId,
            focusedPane: s.activeConversationId === id ? (next?.sessionIds[0] ?? null) : s.focusedPane,
          }
        })
        if (!get().activeConversationId) get().createConversation()
      },

      renameConversation(id, title) {
        const clean = title.trim()
        if (clean) get().updateConversation(id, { title: clean, titleEdited: true })
      },

      openConversation(id) {
        const state = get()
        const conversation = state.conversations[id]
        if (!conversation) return
        set((s) => {
          const sessions = { ...s.sessions }
          const conversations = { ...s.conversations }
          const previous = s.conversations[s.activeConversationId ?? '']
          if (previous && previous.id !== id && conversationIsEmpty(s, previous)) {
            delete conversations[previous.id]
            for (const sessionId of previous.sessionIds) delete sessions[sessionId]
          }
          return { sessions, conversations, activeConversationId: id, focusedPane: conversation.sessionIds[0] ?? null }
        })
      },

      updateSession(id, patch) {
        set((s) => {
          const session = s.sessions[id]
          if (!session) return {}
          const conversation = s.conversations[session.conversationId]
          return {
            sessions: { ...s.sessions, [id]: { ...session, ...patch, id, conversationId: session.conversationId, updatedAt: Date.now() } },
            conversations: conversation
              ? { ...s.conversations, [conversation.id]: { ...conversation, updatedAt: Date.now() } }
              : s.conversations,
          }
        })
      },

      setChatModel(sessionId, ref) {
        const state = get()
        const session = state.sessions[sessionId]
        if (!session) return
        const previous = session.participants[0]
        const previousKind = state.providers.find((p) => p.id === previous?.providerId)?.kind
        const nextKind = state.providers.find((p) => p.id === ref.providerId)?.kind
        const participant = {
          ...makeParticipant(state.providers, ref, []),
          effort: previousKind === nextKind ? previous?.effort : undefined,
          systemPrompt: previous?.systemPrompt,
        }
        get().updateSession(sessionId, { participants: [participant] })
        if (ref.providerId !== DEMO_PROVIDER_ID) set((s) => ({ settings: { ...s.settings, defaultModel: ref } }))
      },

      closeLane(id) {
        const state = get()
        const session = state.sessions[id]
        const conversation = state.conversations[session?.conversationId ?? '']
        if (!session || !conversation || conversation.sessionIds.length <= 1) return
        set((s) => {
          const sessions = { ...s.sessions }
          delete sessions[id]
          const sessionIds = conversation.sessionIds.filter((sessionId) => sessionId !== id)
          return {
            sessions,
            conversations: { ...s.conversations, [conversation.id]: { ...conversation, sessionIds, updatedAt: Date.now() } },
            focusedPane: s.focusedPane === id ? (sessionIds[0] ?? null) : s.focusedPane,
          }
        })
      },

      focusPane(id) {
        if (get().focusedPane !== id) set({ focusedPane: id })
      },

      toggleTarget(id) {
        const session = get().sessions[id]
        if (session) get().updateSession(id, { broadcastExcluded: !session.broadcastExcluded })
      },

      setRunning(id, running) {
        set((s) => {
          const next = { ...s.running }
          if (running) next[id] = true
          else delete next[id]
          return { running: next }
        })
      },

      requestScrollAnchor(sessionId, messageId) {
        if (!get().sessions[sessionId]) return
        set((s) => ({ scrollAnchors: { ...s.scrollAnchors, [sessionId]: { messageId, requestId: newId() } } }))
      },

      clearScrollAnchor(sessionId, requestId) {
        set((s) => {
          if (s.scrollAnchors[sessionId]?.requestId !== requestId) return {}
          const scrollAnchors = { ...s.scrollAnchors }
          delete scrollAnchors[sessionId]
          return { scrollAnchors }
        })
      },

      addMessage(sessionId, message) {
        const session = get().sessions[sessionId]
        if (session) get().updateSession(sessionId, { messages: [...session.messages, message] })
      },

      patchMessage(sessionId, messageId, patch) {
        set((s) => {
          const session = s.sessions[sessionId]
          if (!session) return {}
          const messages = session.messages.map((m) => (m.id === messageId ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m))
          return { sessions: { ...s.sessions, [sessionId]: { ...session, messages } } }
        })
      },

      appendToMessage(sessionId, messageId, text, reasoning) {
        set((s) => {
          const session = s.sessions[sessionId]
          if (!session) return {}
          const messages = session.messages.map((m) =>
            m.id === messageId
              ? { ...m, content: m.content + text, reasoning: reasoning ? (m.reasoning ?? '') + reasoning : m.reasoning }
              : m,
          )
          return { sessions: { ...s.sessions, [sessionId]: { ...session, messages } } }
        })
      },

      truncateFrom(sessionId, messageId) {
        const session = get().sessions[sessionId]
        if (!session) return
        const index = session.messages.findIndex((m) => m.id === messageId)
        if (index >= 0) get().updateSession(sessionId, { messages: session.messages.slice(0, index) })
      },

      autoTitle(sessionId, text) {
        const state = get()
        const conversation = state.conversations[state.sessions[sessionId]?.conversationId ?? '']
        if (!conversation || conversation.titleEdited || conversation.title !== '新对话') return
        get().updateConversation(conversation.id, { title: autoTitle(text) })
      },

      addProvider(presetId) {
        const preset = PRESETS.find((p) => p.id === presetId)
        if (!preset) throw new Error(`未知的服务商预设：${presetId}`)
        const taken = new Set(get().providers.map((p) => p.id))
        const id = taken.has(preset.id) ? `${preset.id}-${newId().slice(0, 8)}` : preset.id
        const provider = providerFromPreset(preset, id)
        set((s) => ({
          providers: [...s.providers.filter((p) => p.id !== DEMO_PROVIDER_ID), provider, ...s.providers.filter((p) => p.id === DEMO_PROVIDER_ID)],
        }))
        return id
      },

      updateProvider(id, patch) {
        set((s) => ({ providers: s.providers.map((p) => (p.id === id ? { ...p, ...patch, id } : p)) }))
      },

      removeProvider(id) {
        if (id === DEMO_PROVIDER_ID) return
        set((s) => {
          const savedKeys = { ...s.savedKeys }
          delete savedKeys[id]
          return { providers: s.providers.filter((p) => p.id !== id), savedKeys }
        })
        void removeKey(id).catch((err: unknown) => console.error('Could not remove API key', err))
      },

      setProviderModels(id, models) {
        set((s) => ({ providers: s.providers.map((p) => (p.id === id ? { ...p, models: mergeModels(p.models, models) } : p)) }))
        adoptRealModel()
      },

      updateSettings(patch) {
        set((s) => ({ settings: { ...s.settings, ...patch } }))
      },

      updateFeatures(patch) {
        set((s) => ({ settings: { ...s.settings, features: { ...s.settings.features, ...patch } } }))
      },

      resetSettings() {
        set({ settings: { ...DEFAULT_SETTINGS, features: { ...DEFAULT_SETTINGS.features } } })
      },

      openSettings(tab, providerId) {
        set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab, settingsProviderId: providerId ?? null }))
      },
      closeSettings() {
        set({ settingsOpen: false })
      },
      openCompare(broadcastId) {
        set({ compareBroadcastId: broadcastId })
      },
      closeCompare() {
        set({ compareBroadcastId: null })
      },
      setNewCompareOpen(open) {
        set({ newCompareOpen: open })
      },
      toggleSidebar() {
        set((s) => ({ sidebarOpen: !s.sidebarOpen }))
      },

      importSnapshot(importedSessions, importedProviders, importedConversations) {
        let added = 0
        set((s) => {
          const sessions = { ...s.sessions }
          const conversations = { ...s.conversations }
          const used = new Set<string>()
          const now = Date.now()

          const legacyConversations = new Map<string, string>()
          const addSession = (original: Session, conversationId: string): string | null => {
            if (!original || typeof original.id !== 'string' || !Array.isArray(original.messages) || used.has(original.id)) return null
            used.add(original.id)
            const id = sessions[original.id] ? newId() : original.id
            const legacy = original as Session & { kind?: string }
            const firstParticipant = original.participants[0]?.id
            sessions[id] = {
              ...original,
              id,
              conversationId,
              participants: Array.isArray(original.participants) ? original.participants.slice(0, 1) : [],
              messages: original.messages.map((m) => ({
                ...m,
                status: m.status === 'streaming' ? 'stopped' : m.status,
                excludeFromContext:
                  m.excludeFromContext || (legacy.kind === 'group' && m.role === 'assistant' && m.participantId !== firstParticipant),
              })),
            }
            return id
          }

          for (const original of importedConversations ?? []) {
            if (!original || typeof original.id !== 'string' || !Array.isArray(original.sessionIds)) continue
            const id = conversations[original.id] ? newId() : original.id
            const sessionIds: string[] = []
            for (const sessionId of original.sessionIds) {
              const session = importedSessions.find((candidate) => candidate.id === sessionId)
              const addedId = session ? addSession(session, id) : null
              if (addedId) sessionIds.push(addedId)
            }
            if (!sessionIds.length) continue
            conversations[id] = { ...original, id, sessionIds }
            added++
          }

          for (const original of importedSessions) {
            if (used.has(original.id)) continue
            const broadcastIds = [...new Set(original.messages.map((m) => m.broadcastId).filter((id): id is string => !!id))]
            let id = broadcastIds.map((broadcastId) => legacyConversations.get(broadcastId)).find((conversationId): conversationId is string => !!conversationId)
            if (!id || !conversations[id]) {
              id = newId()
              const legacy = original as Session & { title?: string; titleEdited?: boolean; pinned?: boolean }
              conversations[id] = {
                id,
                title: legacy.title || '新对话',
                titleEdited: legacy.titleEdited,
                pinned: legacy.pinned,
                sessionIds: [],
                createdAt: original.createdAt || now,
                updatedAt: original.updatedAt || now,
              }
              added++
            }
            const sessionId = addSession(original, id)
            if (!sessionId) continue
            conversations[id].sessionIds.push(sessionId)
            conversations[id].updatedAt = Math.max(conversations[id].updatedAt, original.updatedAt || now)
            for (const broadcastId of broadcastIds) legacyConversations.set(broadcastId, id)
          }

          const known = new Set(s.providers.map((p) => p.id))
          const extra = (importedProviders ?? []).filter(
            (p) => p && typeof p.id === 'string' && (p.kind as string) !== 'chatgpt' && !known.has(p.id),
          )
          return { sessions, conversations, providers: [...s.providers, ...extra] }
        })
        return added
      },

      deleteAllConversations() {
        set({ conversations: {}, sessions: {}, activeConversationId: null, focusedPane: null })
        get().createConversation()
      },
    }),
    {
      name: 'parallax-state',
      version: 1,
      storage,
      partialize: (s): PersistedState => ({
        conversations: s.conversations,
        sessions: s.sessions,
        providers: s.providers,
        settings: s.settings,
        activeConversationId: s.activeConversationId,
        focusedPane: s.focusedPane,
        sidebarOpen: s.sidebarOpen,
      }),
      onRehydrateStorage: () => (state, error) => {
        if (error) console.error('Could not load saved data', error)
        void (state ?? useStore.getState()).finishHydration()
      },
    },
  ),
)

/** Unused demo-only lanes switch to the first real model after a key is saved. */
function adoptRealModel() {
  const state = useStore.getState()
  const ref = defaultModelRef(state)
  if (!ref || ref.providerId === DEMO_PROVIDER_ID) return
  const ids = state.conversations[state.activeConversationId ?? '']?.sessionIds ?? []
  for (const id of ids) {
    const session = state.sessions[id]
    const placeholder = !session?.participants[0] || session.participants[0].providerId === DEMO_PROVIDER_ID
    if (session && session.messages.length === 0 && placeholder) state.setChatModel(id, ref)
  }
}

/** Conversations and their independent lanes. API keys are never included. */
export function exportSnapshot() {
  const s = useStore.getState()
  return {
    app: 'parallax',
    version: __APP_VERSION__,
    exportedAt: new Date().toISOString(),
    settings: s.settings,
    providers: s.providers,
    conversations: Object.values(s.conversations),
    sessions: Object.values(s.sessions),
  }
}
