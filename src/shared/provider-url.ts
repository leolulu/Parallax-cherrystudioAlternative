const LOCAL_HOSTS: Record<string, true> = { localhost: true, '127.0.0.1': true, '[::1]': true, '::1': true }

/** Remote endpoints must use HTTPS; plain HTTP is limited to an explicit loopback host. */
export function validateNetworkUrl(url: URL): void {
  if (url.username || url.password) throw new Error('URL 不得包含凭据')
  if (url.protocol === 'https:') return
  if (url.protocol === 'http:' && Object.hasOwn(LOCAL_HOSTS, url.hostname)) return
  if (url.protocol === 'http:') throw new Error('远程 HTTP 会泄露 API Key。请使用 HTTPS；HTTP 仅允许用于 localhost。')
  throw new Error(`不支持的 URL 协议：${url.protocol}`)
}

/** Canonical form used both when sealing a key and when authorizing a request. */
export function normalizeBaseUrl(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少服务商 Base URL')
  const url = new URL(value.trim())
  validateNetworkUrl(url)
  if (url.search || url.hash) throw new Error('服务商 Base URL 不能包含查询参数或片段')
  return url.origin + url.pathname.replace(/\/+$/, '')
}
