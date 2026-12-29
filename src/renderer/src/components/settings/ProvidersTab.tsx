import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, KeyRound, LoaderCircle, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { normalizeBaseUrl } from '../../../../shared/provider-url'
import { removeKey, saveKey } from '../../lib/keys'
import { openExternal, runtime } from '../../lib/platform'
import { adapterFor } from '../../lib/providers'
import { DEMO_PROVIDER_ID, availablePresets, presetFor } from '../../lib/providers/presets'
import type { MaxTokensParam, OpenAIProtocol, ProviderConfig } from '../../lib/types'
import { providerReady, useStore } from '../../store'
import { Button, MenuItem, Popover, SettingRow, Switch, cn, inputClass } from '../ui'
import { ModelList, StatusLine, type Status } from './ProviderParts'

function ProviderEditor({ provider }: { provider: ProviderConfig }) {
  const savedKeys = useStore((s) => s.savedKeys)
  const settings = useStore((s) => s.settings)
  const updateProvider = useStore((s) => s.updateProvider)
  const removeProvider = useStore((s) => s.removeProvider)
  const refreshKeys = useStore((s) => s.refreshKeys)
  const setProviderModels = useStore((s) => s.setProviderModels)
  const updateFeatures = useStore((s) => s.updateFeatures)
  const preset = presetFor(provider)
  const hasKey = provider.id in savedKeys
  const lockedBaseUrl = savedKeys[provider.id]
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [keyDraft, setKeyDraft] = useState('')
  const [busy, setBusy] = useState<'key' | 'models' | null>(null)
  const [status, setStatus] = useState<Status>(null)

  useEffect(() => {
    setBaseUrl(provider.baseUrl)
    setKeyDraft('')
    setStatus(null)
  }, [provider.id, provider.baseUrl])

  if (provider.kind === 'demo') {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="text-lg font-semibold">{provider.name}</h3>
          <p className="mt-1 text-sm leading-relaxed text-muted">三个本地模拟模型，无需联网即可体验独立上下文、同时发送、回复对比和附件。</p>
        </div>
        <SettingRow title="显示演示模型" description="接入真实服务商后可关闭。">
          <Switch label="显示演示模型" checked={settings.features.demoProvider} onChange={(v) => updateFeatures({ demoProvider: v })} />
        </SettingRow>
      </div>
    )
  }

  const fetchModels = async (target: ProviderConfig = provider) => {
    setBusy('models')
    setStatus({ kind: 'info', text: '正在连接服务商…' })
    try {
      const models = await adapterFor(target.kind).listModels(target)
      setProviderModels(target.id, models)
      setStatus({ kind: 'ok', text: `连接成功，找到 ${models.length} 个模型。` })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(null)
    }
  }

  const commitBaseUrl = () => {
    const raw = baseUrl.trim()
    if (!raw) {
      updateProvider(provider.id, { baseUrl: '' })
      return
    }
    try {
      const clean = normalizeBaseUrl(raw)
      setBaseUrl(clean)
      if (clean !== provider.baseUrl) updateProvider(provider.id, { baseUrl: clean })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const storeKey = async () => {
    const key = keyDraft.trim()
    if (!key) return
    setBusy('key')
    try {
      const url = normalizeBaseUrl(baseUrl)
      if (url !== provider.baseUrl) updateProvider(provider.id, { baseUrl: url })
      await saveKey(provider.id, key, url)
      await refreshKeys()
      setKeyDraft('')
      setBusy(null)
      await fetchModels({ ...provider, baseUrl: url })
    } catch (err) {
      setBusy(null)
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const forgetKey = async () => {
    try {
      await removeKey(provider.id)
      await refreshKeys()
      setStatus({ kind: 'info', text: 'API Key 已移除。' })
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }

  const keyLockedElsewhere = runtime === 'desktop' && hasKey && lockedBaseUrl && provider.baseUrl !== lockedBaseUrl
  const firstParty = provider.kind === 'anthropic' && provider.baseUrl === 'https://api.anthropic.com'

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <input value={provider.name} onChange={(e) => updateProvider(provider.id, { name: e.target.value })} className="w-full rounded-md bg-transparent text-lg font-semibold outline-none focus:bg-sidebar" aria-label="服务商名称" />
          <p className="text-sm text-muted">
            {preset?.description}{' '}
            {provider.kind === 'anthropic'
              ? 'Anthropic Messages API。'
              : (provider.protocol ?? 'chat-completions') === 'responses'
                ? 'OpenAI 兼容 Responses API。'
                : 'OpenAI 兼容 Chat Completions API。'}
          </p>
        </div>
        <div className="flex items-center gap-2 pt-1">
          <span className="text-sm text-muted">启用</span>
          <Switch label="启用" checked={provider.enabled} onChange={(v) => updateProvider(provider.id, { enabled: v })} />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-sm font-medium">Base URL</div>
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          onBlur={commitBaseUrl}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          placeholder={provider.kind === 'anthropic' ? 'https://api.anthropic.com' : 'https://example.com/v1'}
          className={cn(inputClass, 'font-mono text-[13px]')}
        />
        <p className="text-xs text-subtle">远程服务必须使用 HTTPS。仅 localhost、127.0.0.1 或 [::1] 允许使用 HTTP。</p>
        {keyLockedElsewhere && <p className="text-xs text-warn">已保存的 API Key 绑定到 {lockedBaseUrl}。更改 Base URL 后，请重新保存 API Key。</p>}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium">API Key {!provider.requiresKey && <span className="font-normal text-subtle">（无需填写）</span>}</div>
          {preset?.keyUrl && (
            <button type="button" onClick={() => openExternal(preset.keyUrl!)} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
              获取 API Key <ExternalLink className="size-3" />
            </button>
          )}
        </div>
        {provider.requiresKey && hasKey && (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-sidebar px-3 py-2 text-sm">
            <KeyRound className="size-4 text-ok" />
            <span className="flex-1 text-muted">{runtime === 'desktop' ? '已使用 Windows DPAPI 保存' : '安全存储 API Key 需要 Windows 桌面版'}</span>
            <Button size="sm" variant="ghost" onClick={() => void forgetKey()}>移除</Button>
          </div>
        )}
        {provider.requiresKey && (
          <div className="flex gap-2">
            <input
              type="password"
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void storeKey()}
              placeholder={hasKey ? '粘贴新 API Key 以替换当前值' : '粘贴 API Key'}
              autoComplete="off"
              spellCheck={false}
              className={cn(inputClass, 'font-mono text-[13px]')}
            />
            <Button className="shrink-0 whitespace-nowrap" variant="primary" onClick={() => void storeKey()} disabled={!keyDraft.trim() || busy !== null || runtime !== 'desktop'}>
              {busy === 'key' && <LoaderCircle className="size-4 animate-spin" />} 保存
            </Button>
          </div>
        )}
      </div>

      <SettingRow title="支持图片输入" description="仅在所选模型支持图片时开启。关闭后，图片请求会明确报错，而不是丢弃图片。">
        <Switch label="支持图片输入" checked={!!provider.supportsImages} onChange={(v) => updateProvider(provider.id, { supportsImages: v })} />
      </SettingRow>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium">模型</div>
          <Button size="sm" onClick={() => void fetchModels()} disabled={busy !== null || !!keyLockedElsewhere || !providerReady({ savedKeys, settings }, provider)} title="获取模型列表（同时测试连接）">
            {busy === 'models' ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} 获取模型
          </Button>
        </div>
        <StatusLine status={status} />
        <ModelList provider={provider} />
      </div>

      {provider.kind === 'anthropic' && (
        <div>
          <div className="text-sm font-medium">Claude 选项</div>
          <SettingRow title="显示思考过程" description="对于支持的模型，在回复上方流式显示推理过程。推理强度可在各栏顶部单独设置。">
            <Switch label="显示思考过程" checked={provider.thinking !== false} onChange={(v) => updateProvider(provider.id, { thinking: v })} />
          </SettingRow>
          {firstParty && (
            <SettingRow title="拒答后回退" description="允许 Anthropic 在同一次 API 调用中，使用其支持的回退模型重试被拒答的请求。">
              <Switch label="拒答回退" checked={provider.refusalFallback !== false} onChange={(v) => updateProvider(provider.id, { refusalFallback: v })} />
            </SettingRow>
          )}
        </div>
      )}

      {provider.kind === 'openai' && (
        <div>
          <div className="text-sm font-medium">兼容性</div>
          <SettingRow title="API 协议" description="选择此服务商提供的通信协议。两种协议使用相同的 Base URL 和已保存的 API Key。">
            <select value={provider.protocol ?? 'chat-completions'} onChange={(e) => updateProvider(provider.id, { protocol: e.target.value as OpenAIProtocol })} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm">
              <option value="chat-completions">Chat Completions</option>
              <option value="responses">Responses API</option>
            </select>
          </SettingRow>
          <SettingRow title="输出 Token 上限" description="Chat Completions 使用所选字段；Responses API 使用 max_output_tokens，除非选择“不发送”。">
            <select value={provider.maxTokensParam ?? 'none'} onChange={(e) => updateProvider(provider.id, { maxTokensParam: e.target.value as MaxTokensParam })} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-sm">
              <option value="none">不发送</option>
              <option value="max_tokens">max_tokens</option>
              <option value="max_completion_tokens">max_completion_tokens</option>
            </select>
          </SettingRow>
          {(provider.protocol ?? 'chat-completions') === 'chat-completions' && (
            <SettingRow title="请求 Token 用量" description="在流式响应结束时请求准确的 Token 数量。如果服务器不支持 stream_options，请关闭。">
              <Switch label="请求 Token 用量" checked={!!provider.includeUsage} onChange={(v) => updateProvider(provider.id, { includeUsage: v })} />
            </SettingRow>
          )}
          <SettingRow title="模型筛选" description="对获取的模型 ID 应用正则表达式。留空则保留全部模型。">
            <input value={provider.modelFilter ?? ''} onChange={(e) => updateProvider(provider.id, { modelFilter: e.target.value || undefined })} placeholder="例如 ^gpt-" className={cn(inputClass, 'h-8 w-56 py-1 font-mono text-xs')} />
          </SettingRow>
        </div>
      )}

      <div className="flex justify-end border-t border-line pt-4">
        <Button variant="danger" onClick={() => { if (window.confirm(`移除 ${provider.name}？已保存的 API Key 也会删除。`)) removeProvider(provider.id) }}>
          <Trash2 className="size-4" /> 移除服务商
        </Button>
      </div>
    </div>
  )
}

export function ProvidersTab() {
  const providers = useStore((s) => s.providers)
  const savedKeys = useStore((s) => s.savedKeys)
  const settings = useStore((s) => s.settings)
  const addProvider = useStore((s) => s.addProvider)
  const requested = useStore((s) => s.settingsProviderId)
  const [selectedId, setSelectedId] = useState<string | null>(requested)
  const [adding, setAdding] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (requested) setSelectedId(requested)
  }, [requested])

  const selected = useMemo(() => providers.find((p) => p.id === selectedId) ?? providers.find((p) => p.kind !== 'demo') ?? providers[0], [providers, selectedId])

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-56 shrink-0 flex-col border-r border-line">
        <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {providers.map((provider) => {
            const ready = providerReady({ savedKeys, settings }, provider)
            return (
              <button key={provider.id} type="button" onClick={() => setSelectedId(provider.id)} className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm', selected?.id === provider.id ? 'bg-hover' : 'hover:bg-hover')}>
                <span className={cn('size-2 shrink-0 rounded-full', !provider.enabled || (provider.id === DEMO_PROVIDER_ID && !settings.features.demoProvider) ? 'bg-line' : ready ? 'bg-ok' : 'bg-warn')} />
                <span className="min-w-0 flex-1 truncate">{provider.name}</span>
              </button>
            )
          })}
        </div>
        <div className="border-t border-line p-2">
          <Button className="w-full" onClick={(e) => setAdding(e.currentTarget)}><Plus className="size-4" /> 添加服务商</Button>
          <Popover anchor={adding} open={!!adding} onClose={() => setAdding(null)} className="max-h-96 w-72 overflow-y-auto">
            {availablePresets().map((preset) => (
              <MenuItem key={preset.id} onClick={() => { setSelectedId(addProvider(preset.id)); setAdding(null) }}>
                <span className="block"><span className="block">{preset.name}</span><span className="block text-xs text-subtle">{preset.description}</span></span>
              </MenuItem>
            ))}
          </Popover>
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto p-6">
        {runtime !== 'desktop' && (
          <div className="mb-5 rounded-xl border border-line bg-sidebar px-4 py-3 text-[13px] leading-relaxed text-muted">浏览器预览仅供体验本地演示。Windows 桌面版使用 DPAPI 保存 API Key；此预览不会将 API Key 保存到 localStorage。</div>
        )}
        {selected ? <ProviderEditor key={selected.id} provider={selected} /> : <p className="text-sm text-muted">暂无服务商。</p>}
      </div>
    </div>
  )
}
