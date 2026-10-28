import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { Db } from './db/index.ts'
import { apiKeys, sessions, users } from './db/schema.ts'
import { newId, randomToken } from './ids.ts'

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>
const SESSION_DAYS = 30

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** scrypt with a random salt, stored as "salt:hash" in hex. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const hash = await scryptAsync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64)
  const expected = Buffer.from(hash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Create a session; returns the cookie value. Only its hash is stored. */
export async function createSession(db: Db, userId: string): Promise<{ token: string; expires: Date }> {
  const token = randomToken(32)
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
  await db.insert(sessions).values({ id: sha256(token), userId, expiresAt: expires })
  return { token, expires }
}

export async function userForSession(db: Db, token: string | undefined) {
  if (!token) return null
  const [row] = await db
    .select({ id: users.id, email: users.email, demo: users.demo })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date())))
  return row ?? null
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sha256(token)))
}

/** Create an API key for an app; the full key is returned once and only its hash is kept. */
export async function createApiKey(db: Db, appId: string): Promise<{ id: string; key: string; prefix: string }> {
  const key = `wk_live_${randomToken(24)}`
  const prefix = key.slice(0, 12)
  const id = newId('key')
  await db.insert(apiKeys).values({ id, appId, prefix, hash: sha256(key) })
  return { id, key, prefix }
}

const KEY_CACHE_MS = 30_000
const keyCache = new Map<string, { appId: string | null; until: number }>()

/**
 * The app an API key belongs to, or null if the key is unknown or revoked.
 * Lookups are cached for 30 seconds so a busy sender does not cost a database
 * write per request; revoking a key therefore takes up to 30 seconds to bite.
 */
export async function appForApiKey(db: Db, key: string | undefined): Promise<string | null> {
  if (!key) return null
  const hash = sha256(key)
  const cached = keyCache.get(hash)
  if (cached && cached.until > Date.now()) return cached.appId
  const [row] = await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(apiKeys.hash, hash), isNull(apiKeys.revokedAt)))
    .returning({ appId: apiKeys.appId })
  const appId = row?.appId ?? null
  keyCache.set(hash, { appId, until: Date.now() + KEY_CACHE_MS })
  return appId
}

/** Forget cached lookups, e.g. right after a key is revoked on this server. */
export function forgetApiKeys(): void {
  keyCache.clear()
}
