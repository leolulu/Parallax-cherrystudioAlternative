import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuthSpec, HttpRequest } from '../shared/bridge'
import { KeyStore, prepareUpstream, type Sealed } from './backend'

const seal = (plain: string): Sealed => ({ data: `mock-sealed:${plain}`, encrypted: true })
const unseal = (stored: Sealed): string => {
  if (!stored.encrypted || !stored.data.startsWith('mock-sealed:')) throw new Error('Invalid mock ciphertext')
  return stored.data.slice('mock-sealed:'.length)
}
const openaiAuth: AuthSpec = {
  providerId: 'openai',
  header: 'authorization',
  prefix: 'Bearer ',
  baseUrl: 'https://api.openai.com/v1',
}

let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(process.cwd(), '.parallax-backend-test-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

function request(url: string, auth?: AuthSpec): HttpRequest {
  return { id: 'request-id', url, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', auth }
}

describe('KeyStore', () => {
  it('seals the provider, normalized base URL and key in one payload', async () => {
    const file = join(dir, 'sealed.json')
    const keys = new KeyStore(file, seal, unseal)
    await keys.set('openai', '  key-one  ', 'https://api.openai.com/v1/')

    const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, Sealed & { baseUrl: string }>
    expect(JSON.parse(unseal(stored.openai))).toEqual({
      providerId: 'openai',
      normalizedBaseUrl: 'https://api.openai.com/v1',
      key: 'key-one',
    })
    expect(keys.list()).toEqual([{ providerId: 'openai', baseUrl: 'https://api.openai.com/v1', encrypted: true }])

    const upstream = prepareUpstream(request('https://api.openai.com/v1/chat/completions', openaiAuth), keys)
    expect(upstream.init.headers.authorization).toBe('Bearer key-one')
  })

  it('does not write a key when encryption fails', async () => {
    const file = join(dir, 'unavailable.json')
    const keys = new KeyStore(
      file,
      () => {
        throw new Error('DPAPI unavailable')
      },
      unseal,
    )

    await expect(keys.set('openai', 'never-write-this', openaiAuth.baseUrl)).rejects.toThrow('DPAPI unavailable')
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects legacy unencrypted records without invoking unseal', async () => {
    const file = join(dir, 'legacy.json')
    await writeFile(
      file,
      JSON.stringify({
        openai: {
          data: Buffer.from('legacy-plaintext', 'utf8').toString('base64'),
          encrypted: false,
          origin: 'https://api.openai.com',
        },
      }),
    )
    const decrypt = vi.fn(unseal)
    const keys = new KeyStore(file, seal, decrypt)
    await keys.load()

    expect(() => keys.keyFor('openai', new URL('https://api.openai.com/v1/models'), openaiAuth.baseUrl)).toThrow(
      /without OS encryption/,
    )
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('requires the exact saved base URL and keeps requests under its path', async () => {
    const keys = new KeyStore(join(dir, 'paths.json'), seal, unseal)
    await keys.set('openai', 'key-one', openaiAuth.baseUrl)

    expect(() => prepareUpstream(request('https://api.openai.com/v2/chat/completions', openaiAuth), keys)).toThrow(/locked to/)
    expect(() => prepareUpstream(request('https://api.openai.com/v1-other/models', openaiAuth), keys)).toThrow(/locked to/)
    expect(() => prepareUpstream(request('https://evil.example/v1/models', openaiAuth), keys)).toThrow(/locked to/)
    expect(() =>
      prepareUpstream(request('https://api.openai.com/v1/models', { ...openaiAuth, baseUrl: 'https://api.openai.com/v2' }), keys),
    ).toThrow(/base URL changed/)
    expect(keys.keyFor('openai', new URL('https://api.openai.com/v1/models'), `${openaiAuth.baseUrl}/`)).toBe('key-one')
  })

  it('authorizes from the decrypted payload rather than editable public metadata', async () => {
    const file = join(dir, 'metadata.json')
    const keys = new KeyStore(file, seal, unseal)
    await keys.set('openai', 'key-one', openaiAuth.baseUrl)
    const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, Sealed & { baseUrl: string }>
    stored.openai.baseUrl = 'https://evil.example/v1'
    await writeFile(file, JSON.stringify(stored))
    await keys.refresh()

    expect(keys.saved('openai')).toEqual({ key: 'key-one', baseUrl: openaiAuth.baseUrl })
    expect(keys.keyFor('openai', new URL('https://api.openai.com/v1/models'), openaiAuth.baseUrl)).toBe('key-one')
  })

  it('keeps changes made by another store sharing the file', async () => {
    const file = join(dir, 'shared.json')
    const first = new KeyStore(file, seal, unseal)
    const second = new KeyStore(file, seal, unseal)
    await first.load()
    await second.load()
    await first.set('openai', 'key-one', openaiAuth.baseUrl)
    await second.set('anthropic', 'key-two', 'https://api.anthropic.com')
    await first.refresh()

    expect(first.list().map((key) => key.providerId).sort()).toEqual(['anthropic', 'openai'])
    await second.remove('openai')
    await first.refresh()
    expect(first.list().map((key) => key.providerId)).toEqual(['anthropic'])
  })
})

describe('prepareUpstream', () => {
  it('allows remote HTTPS and restricts HTTP to explicit loopback hosts', async () => {
    const keys = new KeyStore(join(dir, 'network.json'), seal, unseal)
    expect(prepareUpstream(request('https://api.example.com/v1/models'), keys).url).toBe(
      'https://api.example.com/v1/models',
    )
    for (const host of ['localhost:1234', '127.0.0.1:1234', '[::1]:1234']) {
      expect(prepareUpstream(request(`http://${host}/v1/models`), keys).url).toBe(`http://${host}/v1/models`)
    }
    expect(() => prepareUpstream(request('http://api.example.com/v1/models'), keys)).toThrow(/Remote HTTP/)
    expect(() => prepareUpstream(request('http://127.0.0.2:1234/v1/models'), keys)).toThrow(/Remote HTTP/)
    expect(() => prepareUpstream(request('https://user:pass@api.example.com/v1/models'), keys)).toThrow(/credentials/)

    await expect(keys.set('openai', 'key', 'https://user:pass@api.example.com/v1')).rejects.toThrow(/credentials/)
    await expect(keys.set('openai', 'key', 'https://api.example.com/v1?key=value')).rejects.toThrow(/query or fragment/)
    await expect(keys.set('openai', 'key', 'https://api.example.com/v1#fragment')).rejects.toThrow(/query or fragment/)
  })

  it('validates methods, headers, auth headers and the 64 MiB body limit', () => {
    const keys = new KeyStore(join(dir, 'validation.json'), seal, unseal)
    expect(() => prepareUpstream({ ...request('https://api.example.com/v1/models'), method: 'PUT' }, keys)).toThrow()
    expect(() => prepareUpstream({ ...request('https://api.example.com/v1/models'), headers: null }, keys)).toThrow()
    expect(() =>
      prepareUpstream(request('https://api.example.com/v1/models', { ...openaiAuth, header: 'cookie' }), keys),
    ).toThrow()
    expect(() =>
      prepareUpstream({ ...request('https://api.example.com/v1/models'), body: 'x'.repeat(64 * 1024 * 1024 + 1) }, keys),
    ).toThrow(/64 MiB/)
  })

  it('drops connection credentials and other sensitive request headers', () => {
    const keys = new KeyStore(join(dir, 'headers.json'), seal, unseal)
    const upstream = prepareUpstream(
      {
        ...request('https://api.example.com/v1/models'),
        headers: {
          accept: 'application/json',
          cookie: 'session=secret',
          authorization: 'untrusted-value',
          host: 'evil.example',
          'content-length': '999',
        },
      },
      keys,
    )
    expect(upstream.init.headers).toEqual({ accept: 'application/json' })
  })
})
