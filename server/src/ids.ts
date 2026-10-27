import { randomBytes } from 'node:crypto'

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // Crockford base32: no I, L, O or U

function encode(value: bigint, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) {
    out = ALPHABET[Number(value % 32n)] + out
    value /= 32n
  }
  return out
}

export type IdPrefix = 'usr' | 'app' | 'key' | 'ep' | 'msg' | 'del' | 'att'

/**
 * A ULID-style id with a type prefix, e.g. `msg_01JB8ZK3Q9R2T6V8X0Y4Z7A1BC`.
 * The first 10 characters encode the time in milliseconds, so ids sort by creation time.
 */
export function newId(prefix: IdPrefix, now = Date.now()): string {
  const random = BigInt(`0x${randomBytes(10).toString('hex')}`)
  return `${prefix}_${encode(BigInt(now), 10)}${encode(random, 16)}`
}

/** A random URL-safe secret of `bytes` bytes. */
export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url')
}
