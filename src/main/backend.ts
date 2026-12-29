import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { HttpRequest, SavedKeyInfo } from '../shared/bridge'
import { normalizeBaseUrl, validateNetworkUrl } from '../shared/provider-url'

export interface Sealed {
  data: string
  encrypted: boolean
}

interface StoredKey extends Sealed {
  /** Display metadata only. Request authorization uses the sealed payload. */
  baseUrl?: string
  /** Metadata written by older versions; never used to authorize a request. */
  origin?: string
}

interface KeyPayload {
  providerId: string
  normalizedBaseUrl: string
  key: string
}

const keyPayloadSchema = z.object({
  providerId: z.string().min(1),
  normalizedBaseUrl: z.string().min(1),
  key: z.string().min(1),
})

const MAX_BODY_BYTES = 64 * 1024 * 1024
const httpRequestSchema = z.object({
  id: z.string().min(1),
  url: z.string().min(1),
  method: z.enum(['GET', 'POST']),
  headers: z.record(z.string(), z.string()),
  body: z
    .string()
    .refine((body) => Buffer.byteLength(body, 'utf8') <= MAX_BODY_BYTES, 'Request body exceeds the 64 MiB limit')
    .optional(),
  auth: z
    .object({
      providerId: z.string().min(1),
      header: z.enum(['authorization', 'x-api-key']),
      prefix: z.string().optional(),
      baseUrl: z.string().min(1),
    })
    .optional(),
})

/** API keys sealed with OS encryption and bound to one exact provider base URL. */
export class KeyStore {
  private keys: Record<string, StoredKey> = {}
  private writes: Promise<void> = Promise.resolve()
  private readonly file: string
  private readonly seal: (plain: string) => Sealed
  private readonly unseal: (sealed: Sealed) => string

  constructor(file: string, seal: (plain: string) => Sealed, unseal: (sealed: Sealed) => string) {
    this.file = file
    this.seal = seal
    this.unseal = unseal
  }

  async load(): Promise<void> {
    try {
      this.keys = JSON.parse(await readFile(this.file, 'utf8')) as Record<string, StoredKey>
    } catch {
      this.keys = {}
    }
  }

  private queue(task: () => Promise<void>): Promise<void> {
    this.writes = this.writes.catch(() => undefined).then(task)
    return this.writes
  }

  /** Picks up changes another process made to the file. */
  refresh(): Promise<void> {
    return this.queue(() => this.load())
  }

  private update(change: (keys: Record<string, StoredKey>) => void): Promise<void> {
    return this.queue(async () => {
      await this.load()
      change(this.keys)
      const snapshot = JSON.stringify(this.keys, null, 2)
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      await writeFile(tmp, snapshot, { mode: 0o600 })
      await rename(tmp, this.file)
    })
  }

  list(): SavedKeyInfo[] {
    return Object.entries(this.keys).map(([providerId, stored]) => ({
      providerId,
      baseUrl: stored.baseUrl ?? stored.origin ?? '',
      encrypted: stored.encrypted,
    }))
  }

  async set(providerId: string, key: string, baseUrl: string): Promise<void> {
    if (typeof providerId !== 'string' || !providerId) throw new Error('Missing provider id')
    if (typeof key !== 'string' || !key.trim()) throw new Error('The API key is empty')
    const payload: KeyPayload = { providerId, normalizedBaseUrl: normalizeBaseUrl(baseUrl), key: key.trim() }
    const encrypted = this.seal(JSON.stringify(payload))
    if (!encrypted.encrypted) throw new Error('OS encryption is unavailable; the API key was not saved')
    const stored: StoredKey = { ...encrypted, baseUrl: payload.normalizedBaseUrl }
    await this.update((keys) => {
      keys[providerId] = stored
    })
  }

  async remove(providerId: string): Promise<void> {
    await this.update((keys) => {
      delete keys[providerId]
    })
  }

  private payload(providerId: string): KeyPayload {
    const stored = this.keys[providerId]
    if (!stored) throw new Error('No API key is saved for this provider. Add one in Settings → Providers.')
    if (stored.encrypted !== true) {
      throw new Error('This API key was saved without OS encryption. Save it again to protect it with DPAPI.')
    }

    let payload: KeyPayload
    try {
      payload = keyPayloadSchema.parse(JSON.parse(this.unseal(stored)))
      if (payload.providerId !== providerId || normalizeBaseUrl(payload.normalizedBaseUrl) !== payload.normalizedBaseUrl) {
        throw new Error('Credential binding mismatch')
      }
    } catch {
      throw new Error('The saved API key could not be decrypted or is invalid. Save it again.')
    }
    return payload
  }

  /** The decrypted key and its sealed base URL. */
  saved(providerId: string): { key: string; baseUrl: string } | undefined {
    if (!this.keys[providerId]) return undefined
    const payload = this.payload(providerId)
    return { key: payload.key, baseUrl: payload.normalizedBaseUrl }
  }

  /** Refuses a changed base URL or any request outside the saved origin and base path. */
  keyFor(providerId: string, url: URL, baseUrl: string): string {
    const payload = this.payload(providerId)
    if (normalizeBaseUrl(baseUrl) !== payload.normalizedBaseUrl) {
      throw new Error('The provider base URL changed. Save the API key again before making requests.')
    }
    const savedBase = new URL(payload.normalizedBaseUrl)
    const basePath = savedBase.pathname.replace(/\/+$/, '')
    const underBasePath = !basePath || url.pathname === basePath || url.pathname.startsWith(`${basePath}/`)
    if (url.origin !== savedBase.origin || !underBasePath) {
      throw new Error(`The saved API key is locked to ${payload.normalizedBaseUrl}. Save the key again after changing the base URL.`)
    }
    return payload.key
  }
}

const DROPPED_HEADERS: Record<string, true> = {
  host: true,
  'content-length': true,
  connection: true,
  'proxy-connection': true,
  authorization: true,
  'proxy-authorization': true,
  'x-api-key': true,
  origin: true,
  referer: true,
  cookie: true,
}

/** Validates an untrusted renderer request and attaches its bound credential. */
export function prepareUpstream(
  request: unknown,
  keys: KeyStore,
): { url: string; init: { method: string; headers: Record<string, string>; body?: string } } {
  const parsed: HttpRequest = httpRequestSchema.parse(request)
  const url = new URL(parsed.url)
  validateNetworkUrl(url)
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed.headers)) {
    const lower = name.toLowerCase()
    if (!Object.hasOwn(DROPPED_HEADERS, lower)) headers[lower] = value
  }
  if (parsed.auth) {
    headers[parsed.auth.header] =
      (parsed.auth.prefix ?? '') + keys.keyFor(parsed.auth.providerId, url, parsed.auth.baseUrl)
  }
  return { url: url.href, init: { method: parsed.method, headers, body: parsed.body } }
}
