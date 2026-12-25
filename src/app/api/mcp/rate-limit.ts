import type { DirectoryLookupClient } from './auth'

// ============================================================================
// Fixed-window per-employee rate limiting for `/api/mcp`
// ----------------------------------------------------------------------------
// Serverless instances do not share memory, so the primary counter lives in
// `public.mcp_request_counts`, incremented through `consume_mcp_rate_limit()`
// (`202612251300_mcp_rate_limit_and_oauth_rls.sql`). The function runs under
// the caller's own session (no service-role key) and enforces 60 calls/minute
// and 1,000 calls/day per active employee.
//
// If the migration has not been applied to a preview database yet (`PGRST202`
// or `42883`), we fall back to an in-process fixed-window counter with the
// exact same limits rather than leaving the endpoint unthrottled or broken.
// Any other database error fails closed with `503`.
// ============================================================================

export const MCP_LIMIT_PER_MINUTE = 60
export const MCP_LIMIT_PER_DAY = 1000

const MISSING_RPC_CODES = new Set(['PGRST202', '42883'])

export type RateLimitResult =
  | { ok: true }
  | { ok: false; status: 429; retryAfter: number; error: string }
  | { ok: false; status: 503; error: string }

interface WindowEntry {
  windowStartMs: number
  count: number
}

export class InMemoryFixedWindowLimiter {
  private readonly minuteWindows = new Map<string, WindowEntry>()
  private readonly dayWindows = new Map<string, WindowEntry>()

  consume(employeeId: string, nowMs: number = Date.now()): { allowed: true } | { allowed: false; retryAfter: number } {
    const minWindowMs = 60_000
    const dayWindowMs = 86_400_000
    const minStart = Math.floor(nowMs / minWindowMs) * minWindowMs
    const dayStart = Math.floor(nowMs / dayWindowMs) * dayWindowMs

    if (this.minuteWindows.size > 500) {
      for (const [key, entry] of this.minuteWindows) {
        if (entry.windowStartMs < minStart) this.minuteWindows.delete(key)
      }
    }
    if (this.dayWindows.size > 500) {
      for (const [key, entry] of this.dayWindows) {
        if (entry.windowStartMs < dayStart) this.dayWindows.delete(key)
      }
    }

    const minEntry = this.minuteWindows.get(employeeId)
    const minCount = !minEntry || minEntry.windowStartMs !== minStart ? 1 : minEntry.count + 1
    this.minuteWindows.set(employeeId, { windowStartMs: minStart, count: minCount })

    const dayEntry = this.dayWindows.get(employeeId)
    const dayCount = !dayEntry || dayEntry.windowStartMs !== dayStart ? 1 : dayEntry.count + 1
    this.dayWindows.set(employeeId, { windowStartMs: dayStart, count: dayCount })

    if (minCount > MCP_LIMIT_PER_MINUTE) {
      const retryAfter = Math.max(1, Math.ceil((minStart + minWindowMs - nowMs) / 1000))
      return { allowed: false, retryAfter }
    }
    if (dayCount > MCP_LIMIT_PER_DAY) {
      const retryAfter = Math.max(1, Math.ceil((dayStart + dayWindowMs - nowMs) / 1000))
      return { allowed: false, retryAfter }
    }

    return { allowed: true }
  }

  reset() {
    this.minuteWindows.clear()
    this.dayWindows.clear()
  }
}

const fallbackLimiter = new InMemoryFixedWindowLimiter()

interface RpcPayload {
  allowed?: boolean
  retry_after?: number
}

export async function checkMcpRateLimit(
  supabase: Pick<DirectoryLookupClient, 'rpc'>,
  employeeId: string,
  options: { nowMs?: number; fallback?: InMemoryFixedWindowLimiter } = {},
): Promise<RateLimitResult> {
  const { data, error } = await supabase.rpc('consume_mcp_rate_limit')

  if (error) {
    if (MISSING_RPC_CODES.has(error.code ?? '')) {
      const limiter = options.fallback ?? fallbackLimiter
      const verdict = limiter.consume(employeeId, options.nowMs)
      if (!verdict.allowed) {
        return {
          ok: false,
          status: 429,
          retryAfter: verdict.retryAfter,
          error: 'Rate limit exceeded. Please wait before sending more directory queries.',
        }
      }
      return { ok: true }
    }

    console.error('mcp rate limit: rpc failed', { code: error.code ?? null })
    return {
      ok: false,
      status: 503,
      error: 'The directory is temporarily unavailable.',
    }
  }

  const payload = (data ?? {}) as RpcPayload
  if (payload.allowed === false) {
    const retryAfter =
      typeof payload.retry_after === 'number' && Number.isFinite(payload.retry_after) && payload.retry_after >= 1
        ? Math.ceil(payload.retry_after)
        : 60
    return {
      ok: false,
      status: 429,
      retryAfter,
      error: 'Rate limit exceeded. Please wait before sending more directory queries.',
    }
  }

  return { ok: true }
}
