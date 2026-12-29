import { useRef, useState } from 'react'
import { ChevronDown, Download, ExternalLink, Upload } from 'lucide-react'
import { downloadJson } from '../../lib/format'
import { REPO_URL, bridge, openExternal, runtime } from '../../lib/platform'
import type { Conversation, ProviderConfig, Session, Theme } from '../../lib/types'
import { exportSnapshot, modelLabel, useStore } from '../../store'
import { ModelPicker } from '../ModelPicker'
import { Button, Logo, Segmented, SettingRow, Switch, cn, inputClass } from '../ui'

export function FeaturesTab() {
  const features = useStore((s) => s.settings.features)
  const updateFeatures = useStore((s) => s.updateFeatures)
  return (
    <div className="p-6">
      <p className="mb-2 text-sm text-muted">Core comparison features. No agents, tools, cloud sync or model-to-model chat.</p>
      <SettingRow title="Broadcast prompts" description="Send one message to every lane that has its broadcast antenna enabled.">
        <Switch label="Broadcast prompts" checked={features.broadcast} onChange={(v) => updateFeatures({ broadcast: v })} />
      </SettingRow>
      <SettingRow title="Compare replies" description="Adds a side-by-side reply, speed, length and word-difference view after a broadcast.">
        <Switch label="Compare replies" checked={features.compare} disabled={!features.broadcast} onChange={(v) => updateFeatures({ compare: v })} />
      </SettingRow>
      <SettingRow title="Demo models" description="Simulated local models that need no API key and make no network requests.">
        <Switch label="Demo models" checked={features.demoProvider} onChange={(v) => updateFeatures({ demoProvider: v })} />
      </SettingRow>
    </div>
  )
}

function DefaultModelButton() {
  const defaultModel = useStore((s) => s.settings.defaultModel)
  const providers = useStore((s) => s.providers)
  const updateSettings = useStore((s) => s.updateSettings)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const provider = providers.find((p) => p.id === defaultModel?.providerId)
  return (
    <>
      <Button onClick={(e) => setAnchor(e.currentTarget)}>
        <span className="max-w-48 truncate">{defaultModel ? modelLabel(provider, defaultModel.modelId) : 'Automatic'}</span>
        <ChevronDown className="size-3.5" />
      </Button>
      <ModelPicker anchor={anchor} open={!!anchor} onClose={() => setAnchor(null)} selected={defaultModel} align="end" onSelect={(ref) => updateSettings({ defaultModel: ref })} />
    </>
  )
}

export function GeneralTab() {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  return (
    <div className="p-6">
      <SettingRow title="Theme">
        <Segmented<Theme>
          value={settings.theme}
          onChange={(theme) => update({ theme })}
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </SettingRow>
      <SettingRow title="Send with Enter" description="When off, Enter adds a new line and Ctrl+Enter sends.">
        <Switch label="Send with Enter" checked={settings.sendOnEnter} onChange={(v) => update({ sendOnEnter: v })} />
      </SettingRow>
      <SettingRow title="Show reply stats" description="Time to first token, total time, token count and speed under each reply.">
        <Switch label="Show reply stats" checked={settings.showMetrics} onChange={(v) => update({ showMetrics: v })} />
      </SettingRow>
      <SettingRow title="First chat model" description="Used only when no previous lane configuration exists. New Chat always inherits the current lanes.">
        <DefaultModelButton />
      </SettingRow>
      <SettingRow title="Temperature" description="Leave on Provider default unless you know you need it. Reasoning models may reject sampling parameters.">
        <div className="flex items-center gap-3">
          {settings.temperature != null && (
            <>
              <input type="range" min={0} max={2} step={0.1} value={settings.temperature} onChange={(e) => update({ temperature: Number(e.target.value) })} className="w-28 accent-[var(--accent)]" />
              <span className="w-8 text-right font-mono text-sm">{settings.temperature.toFixed(1)}</span>
            </>
          )}
          <Button size="sm" onClick={() => update({ temperature: settings.temperature == null ? 0.7 : null })}>
            {settings.temperature == null ? 'Provider default' : 'Reset'}
          </Button>
        </div>
      </SettingRow>
      <SettingRow title="Max output tokens" description="Upper limit for one reply. OpenAI-compatible providers send it only when their Compatibility settings allow it.">
        <input
          type="number"
          min={256}
          step={1024}
          value={settings.maxOutputTokens}
          onChange={(e) => update({ maxOutputTokens: Math.max(256, Number(e.target.value) || 256) })}
          className={cn(inputClass, 'h-8 w-28 py-1 text-right font-mono')}
        />
      </SettingRow>
      <div className="pt-4">
        <div className="text-sm font-medium">Default instructions</div>
        <p className="mb-2 mt-0.5 text-[13px] text-muted">Used when a lane has no instructions of its own.</p>
        <textarea
          value={settings.defaultSystemPrompt}
          onChange={(e) => update({ defaultSystemPrompt: e.target.value })}
          placeholder="e.g. Be concise. Use metric units."
          className={cn(inputClass, 'min-h-24 resize-y')}
        />
      </div>
    </div>
  )
}

interface ImportFile {
  app?: string
  conversations?: Conversation[]
  sessions?: Session[]
  providers?: ProviderConfig[]
}

export function DataTab() {
  const importSnapshot = useStore((s) => s.importSnapshot)
  const deleteAllConversations = useStore((s) => s.deleteAllConversations)
  const resetSettings = useStore((s) => s.resetSettings)
  const count = useStore((s) =>
    Object.values(s.conversations).filter((c) => c.sessionIds.some((id) => (s.sessions[id]?.messages.length ?? 0) > 0)).length,
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string | null>(null)

  return (
    <div className="p-6">
      <p className="mb-2 text-sm text-muted">
        {runtime === 'desktop'
          ? 'Chats, attachments, settings and the Chromium profile are stored in the data folder beside the app. API keys use Windows DPAPI and are never exported.'
          : 'Browser preview: chats stay in this browser. Secure API-key storage requires the Windows desktop build.'}
      </p>
      <SettingRow title="Export chats" description={`Download all ${count} conversations, independent lane histories, settings and provider list as JSON.`}>
        <Button onClick={() => downloadJson(`parallax-${new Date().toISOString().slice(0, 10)}.json`, exportSnapshot())}><Download className="size-4" /> Export</Button>
      </SettingRow>
      <SettingRow title="Import chats" description="Add conversations from a Parallax export. Existing chats are kept; API keys are never imported.">
        <>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              try {
                const data = JSON.parse(await file.text()) as ImportFile
                if (data.app !== 'parallax' || !Array.isArray(data.sessions)) throw new Error('This is not a Parallax export.')
                const added = importSnapshot(data.sessions, data.providers, data.conversations)
                setMessage(`Imported ${added} conversation${added === 1 ? '' : 's'}.`)
              } catch (err) {
                setMessage(`Import failed: ${err instanceof Error ? err.message : String(err)}`)
              }
            }}
          />
          <Button onClick={() => fileInput.current?.click()}><Upload className="size-4" /> Import</Button>
        </>
      </SettingRow>
      {message && <p className="py-2 text-sm text-muted">{message}</p>}
      <SettingRow title="Delete all chats" description="Removes every conversation and every independent model history. Providers, keys and settings stay.">
        <Button variant="danger" onClick={() => { if (window.confirm('Delete all chats? This cannot be undone.')) deleteAllConversations() }}>Delete all</Button>
      </SettingRow>
      <SettingRow title="Reset settings" description="Restores general and comparison settings to their defaults.">
        <Button variant="danger" onClick={() => { if (window.confirm('Reset all settings to their defaults?')) resetSettings() }}>Reset</Button>
      </SettingRow>
    </div>
  )
}

function LinkButton({ href, children }: { href: string; children: string }) {
  return <Button onClick={() => openExternal(href)}>{children} <ExternalLink className="size-3.5" /></Button>
}

export function AboutTab() {
  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center gap-4">
        <Logo className="size-14" />
        <div>
          <div className="text-xl font-semibold">Parallax</div>
          <div className="text-sm text-muted">Version {__APP_VERSION__} · {runtime === 'desktop' ? `Windows portable (Electron ${bridge?.versions.electron})` : 'browser preview'}</div>
        </div>
      </div>
      <p className="max-w-xl text-sm leading-relaxed text-muted">One prompt, many independent model contexts. No accounts, agents, MCP, knowledge base, cloud sync, telemetry or automatic updates.</p>
      <p className="max-w-xl text-sm leading-relaxed text-muted">Messages go only to the providers you configure. API keys stay in the Windows main process and are bound to their saved base URL.</p>
      <div className="flex flex-wrap gap-2">
        <LinkButton href={REPO_URL}>Upstream source</LinkButton>
        <LinkButton href={`${REPO_URL}/issues`}>Report an upstream issue</LinkButton>
      </div>
    </div>
  )
}
