import type { Conversation, MessageMetrics } from './types'

export function formatSeconds(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
}

export function formatCount(n: number): string {
  if (n < 1000) return String(n)
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`
}

export function tokensPerSecond(metrics: MessageMetrics | undefined): number | undefined {
  if (!metrics?.outputTokens || metrics.totalMs == null) return undefined
  const streamingMs = metrics.totalMs - (metrics.firstTokenMs ?? 0)
  if (streamingMs < 200) return undefined
  return metrics.outputTokens / (streamingMs / 1000)
}

export function metricParts(metrics: MessageMetrics | undefined): string[] {
  if (!metrics) return []
  const parts: string[] = []
  if (metrics.firstTokenMs != null) parts.push(`${formatSeconds(metrics.firstTokenMs)} to first token`)
  if (metrics.totalMs != null) parts.push(`${formatSeconds(metrics.totalMs)} total`)
  if (metrics.outputTokens) parts.push(`${formatCount(metrics.outputTokens)} tokens`)
  const tps = tokensPerSecond(metrics)
  if (tps) parts.push(`${Math.round(tps)} tok/s`)
  return parts
}

const DAY = 24 * 60 * 60 * 1000

export function conversationGroups(conversations: Conversation[]): Array<{ label: string; conversations: Conversation[] }> {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const buckets: Array<{ label: string; test: (t: number) => boolean; conversations: Conversation[] }> = [
    { label: 'Today', test: (t) => t >= startOfToday, conversations: [] },
    { label: 'Yesterday', test: (t) => t >= startOfToday - DAY, conversations: [] },
    { label: 'Previous 7 days', test: (t) => t >= startOfToday - 7 * DAY, conversations: [] },
    { label: 'Previous 30 days', test: (t) => t >= startOfToday - 30 * DAY, conversations: [] },
    { label: 'Older', test: () => true, conversations: [] },
  ]
  const pinned: Conversation[] = []
  for (const conversation of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (conversation.pinned) {
      pinned.push(conversation)
      continue
    }
    buckets.find((b) => b.test(conversation.updatedAt))!.conversations.push(conversation)
  }
  const groups = buckets.filter((b) => b.conversations.length).map(({ label, conversations }) => ({ label, conversations }))
  return pinned.length ? [{ label: 'Pinned', conversations: pinned }, ...groups] : groups
}

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
