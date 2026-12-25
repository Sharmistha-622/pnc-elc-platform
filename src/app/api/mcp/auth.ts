import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'
import { allowedEmailDomains, isAllowedEmail } from '@/lib/auth/allowedEmail'
import { passes } from '@/lib/rbac/guard'
import { resolveRole } from '@/lib/rbac/resolveRole'
import {
  extractBearerToken,
  MCP_CORS_HEADERS,
  wwwAuthenticateHeader,
} from './oauth-metadata'

// ============================================================================
// Bearer authentication and active-employee gate for `/api/mcp`
// ----------------------------------------------------------------------------
// Every query on this path runs as the signed-in caller under RLS, bound to
// their own Supabase JWT — never cookies and never the service-role key.
//
// Four checks must all pass before any tool or rate-limit query runs:
//   1. `Authorization: Bearer <token>` is present (otherwise `401` + RFC 9728
//      `WWW-Authenticate` so the MCP client initiates OAuth).
//   2. `supabase.auth.getUser(token)` validates the JWT with Supabase Auth.
//   3. The account belongs to an allowed organisation domain (`isAllowedEmail`)
//      and resolves to a staff role (`passes(resolved, 'myTeam')` rejects
//      outsiders, ended accounts, candidates and pre-joiners).
//   4. The account maps to a row in `public.directory` whose `status` is
//      `'active'`. Missing and exited records receive the exact same `403`
//      message so a refusal reveals nothing about who exists or has left.
//
// Logging records a message and an error code only — never tokens, emails or
// request payloads (REVIEW.md §3).
// ============================================================================

const UNAUTHENTICATED = 'Authentication required.'
const FORBIDDEN = 'You do not have access to this resource.'
const UNAVAILABLE = 'The directory is temporarily unavailable.'

export interface DirectoryLookupClient {
  auth: {
    getUser: (jwt?: string) => Promise<{
      data: { user: User | null }
      error: { code?: string; message?: string } | null
    }>
  }
  from: SupabaseClient['from']
  rpc: (
    fn: string,
  ) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>
}

export type McpAuthResult =
  | {
      ok: true
      supabase: DirectoryLookupClient
      employeeId: string
    }
  | {
      ok: false
      status: 401 | 403 | 503
      headers: Record<string, string>
      error: string
    }

/**
 * Builds a stateless Supabase client authenticated solely with the caller's
 * Bearer JWT, so PostgREST enforces RLS as that user.
 */
export function createBearerSupabaseClient(token: string): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) {
    throw new Error('Supabase URL or anon key is not configured.')
  }

  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}

export async function authenticateMcpCaller(
  request: Request,
  clientFactory: (token: string) => DirectoryLookupClient = createBearerSupabaseClient,
): Promise<McpAuthResult> {
  const token = extractBearerToken(request.headers.get('authorization'))
  if (!token) {
    return {
      ok: false,
      status: 401,
      headers: {
        ...MCP_CORS_HEADERS,
        'WWW-Authenticate': wwwAuthenticateHeader(request),
      },
      error: UNAUTHENTICATED,
    }
  }

  let supabase: DirectoryLookupClient
  try {
    supabase = clientFactory(token)
  } catch {
    console.error('mcp auth: client configuration missing', { code: 'missing_env' })
    return {
      ok: false,
      status: 503,
      headers: MCP_CORS_HEADERS,
      error: UNAVAILABLE,
    }
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token)

  if (authError || !user) {
    return {
      ok: false,
      status: 401,
      headers: {
        ...MCP_CORS_HEADERS,
        'WWW-Authenticate': wwwAuthenticateHeader(request, 'invalid_token'),
      },
      error: UNAUTHENTICATED,
    }
  }

  const email = user.email?.trim() ?? null
  if (!email || !isAllowedEmail(email, allowedEmailDomains())) {
    return {
      ok: false,
      status: 403,
      headers: MCP_CORS_HEADERS,
      error: FORBIDDEN,
    }
  }

  // Never pass cookie role overrides on bearer requests.
  const resolved = resolveRole(user)
  if (!passes(resolved, 'myTeam')) {
    return {
      ok: false,
      status: 403,
      headers: MCP_CORS_HEADERS,
      error: FORBIDDEN,
    }
  }

  // Read `public.directory` rather than `public.employees`: Layer 1 keeps the
  // connector off `employees` in code, and Layer 2 blocks OAuth client tokens
  // on `employees` in RLS while keeping `public.directory` open to staff.
  const escapedEmail = email.replace(/[\\%_]/g, '\\$&')
  const { data: rows, error: directoryError } = await supabase
    .from('directory')
    .select('id, status')
    .ilike('email', escapedEmail)
    .limit(1)

  if (directoryError) {
    console.error('mcp auth: directory lookup failed', { code: directoryError.code ?? null })
    return {
      ok: false,
      status: 503,
      headers: MCP_CORS_HEADERS,
      error: UNAVAILABLE,
    }
  }

  const employee = ((rows ?? []) as { id?: string | null; status?: string | null }[])[0]
  if (!employee?.id || employee.status !== 'active') {
    return {
      ok: false,
      status: 403,
      headers: MCP_CORS_HEADERS,
      error: FORBIDDEN,
    }
  }

  return {
    ok: true,
    supabase,
    employeeId: employee.id,
  }
}
