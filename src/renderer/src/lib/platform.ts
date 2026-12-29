import type { ParallaxBridge } from '../../../shared/bridge'

export type Runtime = 'desktop' | 'web'

function detectBridge(): ParallaxBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.parallax
}

export const bridge: ParallaxBridge | undefined = detectBridge()
export const runtime: Runtime = bridge ? 'desktop' : 'web'
export const isDesktop = runtime === 'desktop'

export const REPO_URL = 'https://github.com/leolulu/Parallax-cherrystudioAlternative'

export function openExternal(url: string) {
  if (bridge) void bridge.openExternal(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

export function newId(): string {
  return crypto.randomUUID()
}
