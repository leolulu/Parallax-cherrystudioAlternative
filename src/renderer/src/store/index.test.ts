import { get as idbGet, set as idbSet } from 'idb-keyval'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation, ProviderConfig, Session } from '../lib/types'
import { DEFAULT_SETTINGS, flushPersistForUpdate, useStore } from './index'

vi.mock('idb-keyval', () => ({
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue(undefined),
  del: vi.fn().mockResolvedValue(undefined),
}))

const provider: ProviderConfig = {
  id: 'p',
  name: 'Provider',
  kind: 'openai',
  baseUrl: 'https://provider.example/v1',
  enabled: true,
  requiresKey: false,
  models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
}

function lane(id: string, modelId: string, effort: 'low' | 'high', excluded: boolean): Session {
  return {
    id,
    conversationId: 'old',
    participants: [{ id: `participant-${id}`, providerId: 'p', modelId, name: modelId, color: '#123456', effort, systemPrompt: `Prompt ${id}` }],
    messages: [{ id: `message-${id}`, role: 'user', content: `History ${id}`, createdAt: 1, status: 'done' }],
    systemPrompt: `Lane ${id}`,
    broadcastExcluded: excluded,
    createdAt: 1,
    updatedAt: 1,
  }
}

function reset() {
  const conversation: Conversation = { id: 'old', title: 'Old conversation', sessionIds: ['one', 'two'], createdAt: 1, updatedAt: 1 }
  useStore.setState({
    conversations: { old: conversation },
    sessions: { one: lane('one', 'a', 'low', false), two: lane('two', 'b', 'high', true) },
    providers: [provider],
    settings: { ...DEFAULT_SETTINGS, features: { ...DEFAULT_SETTINGS.features } },
    activeConversationId: 'old',
    focusedPane: 'one',
    running: {},
    hydrated: true,
  })
}

beforeAll(async () => {
  await vi.waitFor(() => expect(useStore.getState().hydrated).toBe(true))
})

beforeEach(reset)

describe('Chinese font preset', () => {
  it('uses Source Han for new and existing profiles without a font preference', async () => {
    const { fontPreset, ...legacySettings } = DEFAULT_SETTINGS
    expect(fontPreset).toBe('source-han')
    vi.mocked(idbGet).mockResolvedValueOnce({ version: 1, state: { settings: { ...legacySettings, theme: 'dark' } } })

    await useStore.persist.rehydrate()
    expect(useStore.getState().settings).toMatchObject({ fontPreset: 'source-han', theme: 'dark' })
  })

  it('remembers the original preset across reloads and restores Source Han on reset', async () => {
    useStore.getState().updateSettings({ fontPreset: 'original' })
    await flushPersistForUpdate()
    const saved = vi.mocked(idbSet).mock.lastCall?.[1]
    expect(saved).toMatchObject({ state: { settings: { fontPreset: 'original' } } })

    useStore.getState().resetSettings()
    expect(useStore.getState().settings.fontPreset).toBe('source-han')
    vi.mocked(idbGet).mockResolvedValueOnce(saved)
    await useStore.persist.rehydrate()
    expect(useStore.getState().settings.fontPreset).toBe('original')
  })
})

describe('model setup', () => {
  it('starts with an unassigned lane when no provider is ready', async () => {
    useStore.setState({
      conversations: {},
      sessions: {},
      providers: [],
      settings: { ...DEFAULT_SETTINGS, features: { ...DEFAULT_SETTINGS.features } },
      savedKeys: {},
      activeConversationId: null,
      focusedPane: null,
    })

    await useStore.getState().finishHydration()
    const state = useStore.getState()
    const ids = state.conversations[state.activeConversationId!].sessionIds
    expect(ids).toHaveLength(1)
    expect(state.sessions[ids[0]].participants).toEqual([])
    expect(state.sessions[ids[0]].messages).toEqual([])
  })

  it('adopts a fetched model only in empty unassigned lanes of the active conversation', () => {
    const state = useStore.getState()
    const active = state.createConversation()
    const emptyId = useStore.getState().conversations[active].sessionIds[0]
    state.updateSession(emptyId, { participants: [] })
    const selectedId = state.addLane({ providerId: 'p', modelId: 'b' })
    const nonemptyId = state.addLane({ providerId: 'p', modelId: 'c' })
    state.updateSession(nonemptyId, {
      participants: [],
      messages: [{ id: 'question', role: 'user', content: 'Keep my question', createdAt: 1 }],
    })
    state.updateSession('one', { participants: [], messages: [] })

    state.setProviderModels('p', [{ id: 'fetched' }])
    const next = useStore.getState()
    expect(next.sessions[emptyId].participants[0]).toMatchObject({ providerId: 'p', modelId: 'fetched' })
    expect(next.settings.defaultModel).toEqual({ providerId: 'p', modelId: 'fetched' })
    expect(next.sessions[selectedId].participants[0].modelId).toBe('b')
    expect(next.sessions[nonemptyId].participants).toEqual([])
    expect(next.sessions[nonemptyId].messages[0].content).toBe('Keep my question')
    expect(next.sessions.one.participants).toEqual([])
  })

  it('retains automatic selection after credentials refresh for a keyless local provider', async () => {
    useStore.setState({ providers: [{ ...provider, baseUrl: 'http://localhost:11434/v1' }] })
    const id = useStore.getState().createConversation()
    const sessionId = useStore.getState().conversations[id].sessionIds[0]
    useStore.getState().updateSession(sessionId, { participants: [] })

    await useStore.getState().refreshKeys()
    expect(useStore.getState().sessions[sessionId].participants[0]).toMatchObject({ providerId: 'p', modelId: 'a' })
    expect(useStore.getState().sessions[sessionId].messages).toEqual([])
  })
})

describe('New Chat', () => {
  it('creates one independent lane per selected model', () => {
    const id = useStore.getState().createConversation([
      { providerId: 'p', modelId: 'a' },
      { providerId: 'p', modelId: 'b' },
      { providerId: 'p', modelId: 'c' },
    ])
    const state = useStore.getState()
    const lanes = state.conversations[id].sessionIds.map((sessionId) => state.sessions[sessionId])
    expect(lanes).toHaveLength(3)
    expect(lanes.map((lane) => lane.participants.map((p) => p.modelId))).toEqual([['a'], ['b'], ['c']])
  })

  it('inherits every lane setting without copying messages or participant identity', () => {
    const id = useStore.getState().newChat()
    const state = useStore.getState()
    const conversation = state.conversations[id]
    expect(conversation.sessionIds).toHaveLength(2)
    expect(conversation.title).toBe('新对话')
    expect(state.conversations.old.title).toBe('Old conversation')

    const [first, second] = conversation.sessionIds.map((sessionId) => state.sessions[sessionId])
    expect(first.messages).toEqual([])
    expect(second.messages).toEqual([])
    expect(first.participants[0]).toMatchObject({ providerId: 'p', modelId: 'a', effort: 'low', systemPrompt: 'Prompt one' })
    expect(second.participants[0]).toMatchObject({ providerId: 'p', modelId: 'b', effort: 'high', systemPrompt: 'Prompt two' })
    expect(first.systemPrompt).toBe('Lane one')
    expect(second.systemPrompt).toBe('Lane two')
    expect(first.broadcastExcluded).toBe(false)
    expect(second.broadcastExcluded).toBe(true)
    expect(first.participants[0].id).not.toBe('participant-one')
    expect(state.sessions.one.messages[0].content).toBe('History one')
    expect(state.sessions.two.messages[0].content).toBe('History two')
  })

  it('inherits the current combination after adding and removing lanes', () => {
    useStore.getState().addLane({ providerId: 'p', modelId: 'c' })
    let conversation = useStore.getState().conversations.old
    expect(conversation.sessionIds).toHaveLength(3)
    useStore.getState().closeLane('two')
    conversation = useStore.getState().conversations.old
    expect(conversation.sessionIds).toHaveLength(2)

    const id = useStore.getState().newChat()
    const state = useStore.getState()
    const models = state.conversations[id].sessionIds.map((sessionId) => state.sessions[sessionId].participants[0].modelId)
    expect(models).toEqual(['a', 'c'])
  })

  it('restores all independent lanes when a history entry opens', () => {
    const id = useStore.getState().newChat()
    const newLane = useStore.getState().conversations[id].sessionIds[0]
    useStore.getState().addMessage(newLane, { id: 'new-message', role: 'user', content: 'Keep this history', createdAt: 2 })
    useStore.getState().openConversation('old')
    expect(useStore.getState().activeConversationId).toBe('old')
    expect(useStore.getState().conversations.old.sessionIds).toEqual(['one', 'two'])
    expect(useStore.getState().conversations[id]).toBeDefined()
  })
})
