import { NextResponse } from 'next/server'
import { buildProtectedResourceMetadata, MCP_CORS_HEADERS } from '@/app/api/mcp/oauth-metadata'

// ============================================================================
// RFC 9728 OAuth 2.0 Protected Resource Metadata
// ----------------------------------------------------------------------------
// Public discovery document read by MCP clients before sign-in so they learn
// which authorization server mints tokens for `/api/mcp`. Contains no secrets
// and no personal data: only this deployment's `/api/mcp` resource URL and the
// public Supabase Auth issuer URL already shipped to every browser.
// ============================================================================

export function GET(request: Request) {
  return NextResponse.json(buildProtectedResourceMetadata(request), {
    status: 200,
    headers: {
      ...MCP_CORS_HEADERS,
      'Cache-Control': 'public, max-age=300',
    },
  })
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: MCP_CORS_HEADERS,
  })
}
