import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OAuthConsentPage from './page'

const mocks = vi.hoisted(() => ({
  approve: vi.fn(),
  deny: vi.fn(),
  client: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createServerSupabaseClient: mocks.client }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`) },
}))

beforeEach(() => {
  vi.clearAllMocks()
  const result = { data: { redirect_url: 'https://client.example.com/callback' }, error: null }
  mocks.approve.mockResolvedValue(result)
  mocks.deny.mockResolvedValue(result)
  mocks.client.mockResolvedValue({
    auth: {
      getUser: async () => ({ data: { user: { email: 'staff@example.com' } } }),
      oauth: {
        getAuthorizationDetails: async () => ({
          data: {
            authorization_id: 'test-request',
            client: { name: 'Test Directory' },
            redirect_uri: 'https://client.example.com/callback',
            scope: 'openid email profile',
          },
          error: null,
        }),
        approveAuthorization: mocks.approve,
        denyAuthorization: mocks.deny,
      },
    },
    from: () => ({ select: () => ({ ilike: () => ({
      limit: async () => ({ data: [{ name: 'Test Staff', status: 'active' }] }),
    }) }) }),
  })
})

describe('OAuth consent submission', () => {
  it.each(['approve', 'deny'] as const)('preserves the %s button decision through React rendering', async (decision) => {
    const page = await OAuthConsentPage({ searchParams: Promise.resolve({ authorization_id: 'test-request' }) })
    const html = renderToStaticMarkup(page)
    // React removes the name from a button with a function formAction. The
    // shared action belongs on the form so the clicked decision is submitted.
    const button = html.match(new RegExp(`<button[^>]*value="${decision}"[^>]*>`))?.[0]
    expect(button).toContain('name="decision"')

    const findForm = (node: React.ReactNode): React.ReactElement<{ action: (data: FormData) => Promise<void> }> | undefined => {
      if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return
      if (node.type === 'form') return node as React.ReactElement<{ action: (data: FormData) => Promise<void> }>
      for (const child of React.Children.toArray(node.props.children)) {
        const form = findForm(child)
        if (form) return form
      }
    }
    const form = findForm(page)
    expect(form?.props.action).toBeTypeOf('function')
    const data = new FormData()
    data.set('authorization_id', 'test-request')
    data.set('decision', decision)
    await expect(form!.props.action(data)).rejects.toThrow('redirect:https://client.example.com/callback')
    expect(decision === 'approve' ? mocks.approve : mocks.deny).toHaveBeenCalledWith('test-request', { skipBrowserRedirect: true })
    expect(decision === 'approve' ? mocks.deny : mocks.approve).not.toHaveBeenCalled()
  })
})
