// API keys exist only in the Electron main process. Browser previews never
// persist credentials in localStorage or receive plaintext keys.
import { bridge } from './platform'

export async function listSavedKeys(): Promise<Record<string, string>> {
  if (!bridge) return {}
  const saved = await bridge.keys.list()
  return Object.fromEntries(saved.map((k) => [k.providerId, k.baseUrl]))
}

export async function saveKey(providerId: string, key: string, baseUrl: string): Promise<void> {
  if (!bridge) throw new Error('Secure API-key storage requires the Windows desktop app.')
  return bridge.keys.set(providerId, key, baseUrl)
}

export async function removeKey(providerId: string): Promise<void> {
  if (!bridge) return
  return bridge.keys.remove(providerId)
}
