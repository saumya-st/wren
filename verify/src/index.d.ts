export class WebhookVerificationError extends Error {}

export interface HomingEvent<T = unknown> {
  type: string
  timestamp: string
  data: T
}

export type HeaderSource = Headers | Record<string, string | string[] | undefined>

export function verifyWebhook<T = unknown>(
  secret: string,
  headers: HeaderSource,
  rawBody: string | Buffer,
  options?: { toleranceSeconds?: number; now?: number },
): HomingEvent<T>
