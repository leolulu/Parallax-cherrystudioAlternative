const LOCAL_HOSTS: Record<string, true> = { localhost: true, '127.0.0.1': true, '[::1]': true, '::1': true }

/** Remote endpoints must use HTTPS; plain HTTP is limited to an explicit loopback host. */
export function validateNetworkUrl(url: URL): void {
  if (url.username || url.password) throw new Error('URLs containing credentials are not allowed')
  if (url.protocol === 'https:') return
  if (url.protocol === 'http:' && Object.hasOwn(LOCAL_HOSTS, url.hostname)) return
  if (url.protocol === 'http:') throw new Error('Remote HTTP would expose the API key. Use HTTPS; HTTP is allowed only on localhost.')
  throw new Error(`Unsupported URL scheme: ${url.protocol}`)
}

/** Canonical form used both when sealing a key and when authorizing a request. */
export function normalizeBaseUrl(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing provider base URL')
  const url = new URL(value.trim())
  validateNetworkUrl(url)
  if (url.search || url.hash) throw new Error('A provider base URL cannot contain a query or fragment')
  return url.origin + url.pathname.replace(/\/+$/, '')
}
