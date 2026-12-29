// Types shared by the Electron main process, the preload script and the renderer.
// The renderer reaches the network and the key store only through this bridge.

import type { UpdateStatus } from './update'

export interface AuthSpec {
  /** Provider whose saved API key should be attached to the request. */
  providerId: string
  /** Header that carries the key; the main process allows authorization and x-api-key only. */
  header: string
  /** Text placed before the key, e.g. "Bearer ". */
  prefix?: string
  /** Exact normalized base URL supplied when the key was saved. */
  baseUrl: string
}

export interface HttpRequest {
  id: string
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  auth?: AuthSpec
}

export type HttpEvent =
  | { id: string; type: 'head'; status: number; statusText: string; headers: Record<string, string> }
  | { id: string; type: 'data'; chunk: string }
  | { id: string; type: 'end' }
  | { id: string; type: 'error'; message: string; aborted: boolean; code?: string }

export interface SavedKeyInfo {
  providerId: string
  /** Normalized base URL to which the key is bound. */
  baseUrl: string
  /** Legacy records may be false; they cannot be used and must be saved again. */
  encrypted: boolean
}

export interface ParallaxBridge {
  /** Credentials and provider traffic are available only in the Electron app. */
  runtime: 'desktop'
  platform: string
  versions: { electron: string; chrome: string; node: string }
  keys: {
    list(): Promise<SavedKeyInfo[]>
    set(providerId: string, key: string, baseUrl: string): Promise<void>
    remove(providerId: string): Promise<void>
  }
  http: {
    start(request: HttpRequest): Promise<void>
    abort(id: string): Promise<void>
    onEvent(listener: (event: HttpEvent) => void): () => void
  }
  update: {
    getStatus(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    download(): Promise<UpdateStatus>
    apply(): Promise<UpdateStatus>
    onEvent(listener: (status: UpdateStatus) => void): () => void
  }
  openExternal(url: string): Promise<void>
}
