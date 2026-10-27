const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/**
 * Wait before each retry. The first attempt is immediate, so a delivery gets
 * 1 + RETRY_DELAYS.length = 8 attempts over about 28 hours.
 */
export const RETRY_DELAYS = [5 * SECOND, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR, 10 * HOUR]

export const MAX_ATTEMPTS = RETRY_DELAYS.length + 1

/**
 * When to try again after `attemptsMade` failed attempts, or null to give up.
 * Up to 10% jitter spreads out retries so a recovering endpoint is not hit by
 * every queued delivery at once. `scale` shrinks the schedule for demos and tests.
 */
export function nextAttemptDelay(attemptsMade: number, random = Math.random, scale = 1): number | null {
  const base = RETRY_DELAYS[attemptsMade - 1]
  if (base === undefined) return null
  return Math.round(base * scale * (1 + random() * 0.1))
}
