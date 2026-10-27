import { isIP } from 'node:net'

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^0\./]

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true
  if (isIP(host) === 4) return PRIVATE_V4.some((re) => re.test(host))
  if (isIP(host) === 6) return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')
  return false
}

/**
 * Check an endpoint URL. Unless private targets are allowed (local development),
 * reject addresses inside the server's own network so the delivery worker
 * cannot be pointed at internal services or cloud metadata. This checks the
 * URL as written; a public name that resolves to a private address is a known gap.
 */
export function checkEndpointUrl(raw: string, allowPrivate: boolean): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'Not a valid URL'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Use an http or https URL'
  if (url.username || url.password) return 'Do not put credentials in the URL'
  if (!allowPrivate && isPrivateHost(url.hostname)) return 'Private and local addresses are not allowed'
  return null
}
