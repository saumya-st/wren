import { lookup, type LookupAddress, type LookupOptions } from 'node:dns'
import { isIP } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^0\./]

/** Is this IP address inside a private, loopback, link-local or otherwise internal range? */
export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase()
  if (isIP(ip) === 4) return PRIVATE_V4.some((re) => re.test(ip))
  if (isIP(ip) === 6) {
    // IPv4-mapped addresses such as ::ffff:127.0.0.1 reach the IPv4 host.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
    if (mapped) return isPrivateAddress(mapped[1])
    // URLs normalise that to hex: ::ffff:7f00:1.
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip)
    if (hex) {
      const [hi, lo] = [parseInt(hex[1], 16), parseInt(hex[2], 16)]
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
    }
    return ip === '::1' || ip === '::' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')
  }
  return false
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true
  return isPrivateAddress(host)
}

/**
 * Check an endpoint URL. Unless private targets are allowed (local development),
 * reject addresses inside the server's own network so the delivery worker
 * cannot be pointed at internal services or cloud metadata. This checks the
 * URL as written; `publicFetch` checks where the name actually resolves.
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

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/**
 * A DNS lookup that refuses names resolving to private addresses. It runs when
 * the connection is made, so a public name later pointed at an internal
 * address (DNS rebinding) is caught too.
 */
function publicLookup(hostname: string, options: LookupOptions, callback: LookupCallback) {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, [])
    const blocked = addresses.find((a) => isPrivateAddress(a.address))
    if (blocked) return callback(Object.assign(new Error(`${hostname} resolves to a private address (${blocked.address})`), { code: 'EPRIVATE' }), [])
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

const publicAgent = new Agent({ connect: { lookup: publicLookup } })

/** fetch that refuses to connect to private and local addresses, whatever the URL says. */
export const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (isPrivateHost(url.hostname)) throw new Error(`${url.hostname} is a private address`)
  return undiciFetch(url, { ...(init as object), dispatcher: publicAgent }) as unknown as Response
}
