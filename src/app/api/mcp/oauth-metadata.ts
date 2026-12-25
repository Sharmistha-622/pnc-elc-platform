// ============================================================================
// OAuth 2.0 Protected Resource Metadata (RFC 9728) for `/api/mcp`
// ----------------------------------------------------------------------------
// Tells an MCP client (such as Claude's custom connector) that `/api/mcp` is a
// protected resource and points it at our Supabase Auth OAuth 2.1 issuer
// (`<project>.supabase.co/auth/v1`).
//
// Notice the `/auth/v1` path on the issuer: Supabase Auth advertises its
// authorization-server metadata at `/.well-known/oauth-authorization-server/auth/v1`
// and `/auth/v1/.well-known/openid-configuration`, with `issuer` ending in
// `/auth/v1`. Omitting `/auth/v1` sends RFC 8414 clients to a 404.
// ============================================================================

export const MCP_RESOURCE_SCOPES = ['openid', 'email', 'profile'] as const

export const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Retry-After, MCP-Protocol-Version',
}

/** Public origin of this request, without a trailing slash. */
export function requestOrigin(request: Request): string {
  return new URL(request.url).origin.replace(/\/$/, '')
}

/**
 * Supabase Auth OAuth 2.1 issuer URL (`https://<project>.supabase.co/auth/v1`),
 * derived from `NEXT_PUBLIC_SUPABASE_URL`.
 */
export function authorizationServerIssuer(
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  const trimmed = (supabaseUrl ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return null
  return trimmed.endsWith('/auth/v1') ? trimmed : `${trimmed}/auth/v1`
}

/** Where the RFC 9728 metadata document for `/api/mcp` is served. */
export function protectedResourceMetadataUrl(request: Request): string {
  return `${requestOrigin(request)}/.well-known/oauth-protected-resource`
}

/**
 * `WWW-Authenticate` challenge for `401` and `403` responses on `/api/mcp`,
 * formatted per RFC 9728 §5.1 so MCP clients discover the authorization server.
 */
export function wwwAuthenticateHeader(
  request: Request,
  error?: 'invalid_token' | 'insufficient_scope',
): string {
  const metadataUrl = protectedResourceMetadataUrl(request)
  const scope = MCP_RESOURCE_SCOPES.join(' ')
  if (error) {
    return `Bearer error="${error}", resource_metadata="${metadataUrl}", scope="${scope}"`
  }
  return `Bearer resource_metadata="${metadataUrl}", scope="${scope}"`
}

/** Extract a raw Bearer token from an `Authorization` header, or null. */
export function extractBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) return null
  const match = authorizationHeader.match(/^Bearer\s+([^\s]+)$/i)
  return match?.[1]?.trim() || null
}

/** RFC 9728 Protected Resource Metadata payload for `/api/mcp`. */
export function buildProtectedResourceMetadata(
  request: Request,
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
) {
  const origin = requestOrigin(request)
  const issuer = authorizationServerIssuer(supabaseUrl)
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: issuer ? [issuer] : [],
    bearer_methods_supported: ['header'],
    scopes_supported: [...MCP_RESOURCE_SCOPES],
    resource_name: 'ELC Org Directory',
  }
}
