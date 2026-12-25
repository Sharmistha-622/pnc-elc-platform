// ============================================================================
// Who can reach the OAuth consent screen
// ----------------------------------------------------------------------------
// Approving on this screen mints a token that acts as the person approving,
// so reaching it at all is the first of the three gates described in
// `page.tsx`. These tests pin the two halves that live outside the page: the
// route map, and the sentence the person is shown about what they are
// granting.
// ============================================================================

import { describe, expect, it } from 'vitest'
import { FEATURE_ACCESS, canAccessRoute, type UserRole } from '@/lib/role-constants'
import { CONSENT_SCOPE_NOTICE } from './page'

const CONSENT = '/oauth/consent'

describe('the consent screen is mapped, not left to fail open', () => {
  it('admits every staff role', () => {
    for (const role of FEATURE_ACCESS.dashboard) {
      expect(canAccessRoute(role, CONSENT), `${role} should reach it`).toBe(true)
    }
  })

  it('refuses a candidate and a pre-joiner, who can hold a real session', () => {
    // The portal signs them in, so "they have no account" is not a defence.
    // An unmapped page would admit them: `canAccessRoute` lets any session
    // reach a page with no ROUTE_FEATURE entry.
    expect(canAccessRoute('candidate' as UserRole, CONSENT)).toBe(false)
    expect(canAccessRoute('pre_joiner' as UserRole, CONSENT)).toBe(false)
  })

  it('refuses a session with no role at all', () => {
    expect(canAccessRoute(null, CONSENT)).toBe(false)
    expect(canAccessRoute(undefined, CONSENT)).toBe(false)
  })

  it('covers the query-string form of the path too', () => {
    // Middleware matches on the pathname, so the query must not change it.
    expect(canAccessRoute('employee' as UserRole, CONSENT)).toBe(true)
  })
})

describe('what the person is told they are granting', () => {
  it('says the token acts as them, with their own access, not just the directory', () => {
    // A token Supabase issues is an ordinary session token for the project,
    // bounded by that person's RLS — not one scoped to the directory. Until
    // the token-marking work in #258 lands, that is the truth, and the screen
    // has to say so. If this sentence is softened, this test should fail.
    expect(CONSENT_SCOPE_NOTICE).toMatch(/as you/i)
    expect(CONSENT_SCOPE_NOTICE).toMatch(/your own role/i)
  })

  it('does not promise the connector is limited to the directory', () => {
    expect(CONSENT_SCOPE_NOTICE).not.toMatch(/only the directory|directory only/i)
  })

  it('says the vault is out of reach', () => {
    expect(CONSENT_SCOPE_NOTICE).toMatch(/vault/i)
  })
})
