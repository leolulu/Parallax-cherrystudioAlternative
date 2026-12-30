import { useRef, useState } from 'react'
import { ChevronDown, Download, ExternalLink, Upload } from 'lucide-react'
import { downloadJson } from '../../lib/format'
import { REPO_URL, bridge, openExternal, runtime } from '../../lib/platform'
import type { Conversation, FontPreset, ProviderConfig, Session, Theme } from '../../lib/types'
import { exportSnapshot, modelLabel, useStore } from '../../store'
import { ModelPicker } from '../ModelPicker'
import { AboutUpdatePanel } from '../UpdateCenter'
import { Button, Logo, Segmented, SettingRow, Switch, cn, inputClass } from '../ui'

export function FeaturesTab() {
  const features = useStore((s) => s.settings.features)
  const updateFeatures = useStore((s) => s.updateFeatures)
  return (
    <div className="p-6">
      <p className="mb-2 text-sm text-muted">核心对比功能。不包含智能体、工具、云同步或模型间对话。</p>
      <SettingRow title="同时发送提示词" description="向每个已启用同时发送的模型栏发送同一条消息。">
        <Switch label="同时发送提示词" checked={features.broadcast} onChange={(v) => updateFeatures({ broadcast: v })} />
      </SettingRow>
      <SettingRow title="回复对比" description="同时发送后，可并排对比回复、速度、长度和用词差异。">
        <Switch label="回复对比" checked={features.compare} disabled={!features.broadcast} onChange={(v) => updateFeatures({ compare: v })} />
      </SettingRow>
      <SettingRow title="演示模型" description="本地模拟模型，无需 API Key，也不会发起网络请求。">
        <Switch label="演示模型" checked={features.demoProvider} onChange={(v) => updateFeatures({ demoProvider: v })} />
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
        <span className="max-w-48 truncate">{defaultModel ? modelLabel(provider, defaultModel.modelId) : '自动'}</span>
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
      <SettingRow title="主题">
        <Segmented<Theme>
          value={settings.theme}
          onChange={(theme) => update({ theme })}
          options={[
            { value: 'system', label: '跟随系统' },
            { value: 'light', label: '浅色' },
            { value: 'dark', label: '深色' },
          ]}
        />
      </SettingRow>
      <SettingRow title="中文字体" description="未安装思源黑体 VF 时，自动使用原版字体和字重。">
        <Segmented<FontPreset>
          value={settings.fontPreset}
          onChange={(fontPreset) => update({ fontPreset })}
          options={[
            { value: 'source-han', label: '思源黑体' },
            { value: 'original', label: '原版' },
          ]}
        />
      </SettingRow>
      <SettingRow title="Enter 发送" description="关闭后，Enter 换行，Ctrl+Enter 发送。">
        <Switch label="Enter 发送" checked={settings.sendOnEnter} onChange={(v) => update({ sendOnEnter: v })} />
      </SettingRow>
      <SettingRow title="显示回复统计" description="在每条回复下方显示首 Token 时间、总耗时、Token 数量和生成速度。">
        <Switch label="显示回复统计" checked={settings.showMetrics} onChange={(v) => update({ showMetrics: v })} />
      </SettingRow>
      <SettingRow title="首次对话模型" description="仅在不存在此前的模型栏配置时使用。新对话始终沿用当前模型栏。">
        <DefaultModelButton />
      </SettingRow>
      <SettingRow title="温度" description="除非确有需要，否则请使用服务商默认值。推理模型可能不支持采样参数。">
        <div className="flex items-center gap-3">
          {settings.temperature != null && (
            <>
              <input type="range" min={0} max={2} step={0.1} value={settings.temperature} onChange={(e) => update({ temperature: Number(e.target.value) })} className="w-28 accent-[var(--accent)]" />
              <span className="w-8 text-right font-mono text-sm">{settings.temperature.toFixed(1)}</span>
            </>
          )}
          <Button size="sm" onClick={() => update({ temperature: settings.temperature == null ? 0.7 : null })}>
            {settings.temperature == null ? '服务商默认' : '重置'}
          </Button>
        </div>
      </SettingRow>
      <SettingRow title="输出 Token 上限" description="单次回复的输出上限。对于 OpenAI 兼容服务商，仅在兼容性设置允许时发送此参数。">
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
        <div className="text-sm font-medium">默认提示词</div>
        <p className="mb-2 mt-0.5 text-[13px] text-muted">模型栏未设置本栏提示词时使用。</p>
        <textarea
          value={settings.defaultSystemPrompt}
          onChange={(e) => update({ defaultSystemPrompt: e.target.value })}
          placeholder="例如：保持简洁，使用公制单位。"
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
          ? '对话、附件、设置和 Chromium 配置文件保存在应用旁的数据文件夹中。API Key 通过 Windows DPAPI 保护，且不会被导出。'
          : '浏览器预览：对话仅保存在当前浏览器中。安全存储 API Key 需要使用 Windows 桌面版。'}
      </p>
      <SettingRow title="导出对话" description={`以 JSON 格式下载全部 ${count} 个对话、各模型栏的独立历史、设置和服务商列表。`}>
        <Button onClick={() => downloadJson(`parallax-${new Date().toISOString().slice(0, 10)}.json`, exportSnapshot())}><Download className="size-4" /> 导出</Button>
      </SettingRow>
      <SettingRow title="导入对话" description="从 Parallax 导出文件添加对话。保留现有对话，绝不导入 API Key。">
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
                if (data.app !== 'parallax' || !Array.isArray(data.sessions)) throw new Error('这不是 Parallax 导出文件。')
                const added = importSnapshot(data.sessions, data.providers, data.conversations)
                setMessage(`已导入 ${added} 个对话。`)
              } catch (err) {
                setMessage(`导入失败：${err instanceof Error ? err.message : String(err)}`)
              }
            }}
          />
          <Button onClick={() => fileInput.current?.click()}><Upload className="size-4" /> 导入</Button>
        </>
      </SettingRow>
      {message && <p className="py-2 text-sm text-muted">{message}</p>}
      <SettingRow title="删除全部对话" description="删除所有对话及各模型栏的独立历史，保留服务商、API Key 和设置。">
        <Button variant="danger" onClick={() => { if (window.confirm('删除全部对话？此操作无法撤销。')) deleteAllConversations() }}>全部删除</Button>
      </SettingRow>
      <SettingRow title="重置设置" description="将通用和对比设置恢复为默认值。">
        <Button variant="danger" onClick={() => { if (window.confirm('将所有设置恢复为默认值？')) resetSettings() }}>重置</Button>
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
          <div className="text-sm text-muted">版本 {__APP_VERSION__} · {runtime === 'desktop' ? `Windows 便携版（Electron ${bridge?.versions.electron}）` : '浏览器预览'}</div>
        </div>
      </div>
      <p className="max-w-xl text-sm leading-relaxed text-muted">一次提问，多个独立的模型上下文。不包含账号、智能体、MCP、知识库、云同步和遥测。</p>
      <p className="max-w-xl text-sm leading-relaxed text-muted">消息只会发送给你配置的服务商。API Key 保留在 Windows 主进程中，并与保存时的 Base URL 绑定。</p>
      <AboutUpdatePanel />
      <div className="flex flex-wrap gap-2">
        <LinkButton href={REPO_URL}>项目源码</LinkButton>
        <LinkButton href={`${REPO_URL}/issues`}>报告问题</LinkButton>
      </div>
    </div>
  )
}
