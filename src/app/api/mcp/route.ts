import { NextResponse } from 'next/server'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { authenticateMcpCaller, type DirectoryLookupClient } from './auth'
import { loadDirectorySnapshot } from './directory'
import { MCP_CORS_HEADERS } from './oauth-metadata'
import { checkMcpRateLimit, type InMemoryFixedWindowLimiter } from './rate-limit'
import { createOrgDirectoryMcpServer } from './tools'

// ============================================================================
// Stateless Streamable HTTP MCP endpoint (`/api/mcp`, #258)
// ----------------------------------------------------------------------------
// Exposes ELC's read-only org directory to the organisation's Claude custom
// connector. Stateless (`sessionIdGenerator: undefined`, `enableJsonResponse:
// true`) so every request on Vercel is self-contained and holds no memory or
// SSE connection between invocations.
//
// Every query runs under the caller's own Supabase JWT and RLS — no cookie
// auth, no service-role key, and no vault imports anywhere on this path.
// ============================================================================

export interface McpRouteDependencies {
  clientFactory?: (token: string) => DirectoryLookupClient
  fallbackLimiter?: InMemoryFixedWindowLimiter
  nowMs?: () => number
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export async function handleMcpRequest(
  request: Request,
  deps: McpRouteDependencies = {},
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: MCP_CORS_HEADERS })
  }

  // Authenticate every method first so an unauthenticated GET or POST always
  // receives `401` + `WWW-Authenticate` for RFC 9728 OAuth discovery.
  const auth = await authenticateMcpCaller(request, deps.clientFactory)
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status, headers: auth.headers },
    )
  }

  // Stateless serverless Streamable HTTP: no standalone GET SSE stream and no
  // server-held session to DELETE.
  if (request.method !== 'POST') {
    return NextResponse.json(
      { success: false, error: 'Method not allowed. Use POST for stateless MCP requests.' },
      {
        status: 405,
        headers: {
          ...MCP_CORS_HEADERS,
          Allow: 'POST, OPTIONS',
        },
      },
    )
  }

  const rate = await checkMcpRateLimit(auth.supabase, auth.employeeId, {
    fallback: deps.fallbackLimiter,
    nowMs: deps.nowMs?.(),
  })
  if (!rate.ok) {
    const headers: Record<string, string> = { ...MCP_CORS_HEADERS }
    if (rate.status === 429) {
      headers['Retry-After'] = String(rate.retryAfter)
    }
    return NextResponse.json(
      { success: false, error: rate.error },
      { status: rate.status, headers },
    )
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  const server = createOrgDirectoryMcpServer(() => loadDirectorySnapshot(auth.supabase))

  try {
    await server.connect(transport)
    const response = await transport.handleRequest(request)
    return withCors(response)
  } catch {
    console.error('mcp route: transport handling failed', { code: 'transport_error' })
    return NextResponse.json(
      { success: false, error: 'Failed to process MCP request.' },
      { status: 500, headers: MCP_CORS_HEADERS },
    )
  } finally {
    await server.close().catch(() => undefined)
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request)
}

export async function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request)
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request)
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleMcpRequest(request)
}
