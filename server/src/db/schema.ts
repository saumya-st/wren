// Typed mirror of migrations/*.sql for Drizzle queries. The SQL files are the source of truth.
import { boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  demo: boolean('demo').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  expiresAt: ts('expires_at').notNull(),
})

export const apps = pgTable('apps', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const apiKeys = pgTable('api_keys', {
  id: text('id').primaryKey(),
  appId: text('app_id').notNull(),
  prefix: text('prefix').notNull(),
  hash: text('hash').notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
})

export const endpoints = pgTable('endpoints', {
  id: text('id').primaryKey(),
  appId: text('app_id').notNull(),
  url: text('url').notNull(),
  description: text('description').notNull().default(''),
  secret: text('secret').notNull(),
  eventTypes: text('event_types').array().notNull().default([]),
  disabled: boolean('disabled').notNull().default(false),
  disabledReason: text('disabled_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const events = pgTable('events', {
  id: text('id').primaryKey(),
  appId: text('app_id').notNull(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  idempotencyKey: text('idempotency_key'),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export type DeliveryStatus = 'pending' | 'delivering' | 'succeeded' | 'failed'

export const deliveries = pgTable('deliveries', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull(),
  endpointId: text('endpoint_id').notNull(),
  status: text('status').$type<DeliveryStatus>().notNull().default('pending'),
  attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
  lockedUntil: ts('locked_until'),
  lastError: text('last_error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  completedAt: ts('completed_at'),
})

export const attempts = pgTable('attempts', {
  id: text('id').primaryKey(),
  deliveryId: text('delivery_id').notNull(),
  attempt: integer('attempt').notNull(),
  startedAt: ts('started_at').notNull(),
  durationMs: integer('duration_ms').notNull(),
  responseStatus: integer('response_status'),
  responseBody: text('response_body'),
  error: text('error'),
})

export type Endpoint = typeof endpoints.$inferSelect
export type Event = typeof events.$inferSelect
export type Delivery = typeof deliveries.$inferSelect
export type Attempt = typeof attempts.$inferSelect
