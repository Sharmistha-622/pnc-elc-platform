// ============================================================================
// The OAuth consent screen
// ----------------------------------------------------------------------------
// Supabase Auth is the authorization server for ELC's read-only org-directory
// connector (#258). It handles the protocol; this page is the one part it
// cannot provide, because only we know who may say yes.
//
// Supabase sends the browser here — Site URL + the Authorization Path set in
// Authentication → OAuth Server — with `authorization_id` in the query. This
// page shows the person who is asking, for what, and as whom, and then calls
// `approveAuthorization` or `denyAuthorization`. It never mints a code or a
// token itself: Supabase does that, after we say which way the person chose.
//
// WHO MAY APPROVE
//   A signed-in staff member whose employee record is `active`, and nobody
//   else. Three checks stand in front of this page, and the third is here:
//     1. `middleware.ts` refuses a session with no role at all, which is how
//        an account outside the organisation's domains is turned away.
//     2. `connectorConsent` in ROUTE_FEATURE keeps candidates and pre-joiners
//        out. They can hold a real Supabase session — the token portal signs
//        them in — and an unmapped page would let them reach this one.
//     3. This page refuses anyone with no employee record, or one that is not
//        active, because approving mints a token that acts as that person.
//
// WHAT THE PERSON IS TOLD
//   The client's name and the exact address it will be sent back to, so a
//   client that is not the one they expected is visible rather than implied.
//   And the plain truth about what the token reaches: ELC as them, with their
//   own role's access — not only the directory. That stays true until the
//   token-marking work in #258 lands, and the wording is pinned by a test so
//   it cannot quietly drift away from what is actually granted.
//
// LOGGING
//   A message and a code. No authorization id, no email, no client name, no
//   redirect address (REVIEW.md §3).
// ============================================================================

import { redirect } from 'next/navigation'
import { ShieldCheck } from 'lucide-react'
import { createServerSupabaseClient } from '@/lib/supabase/server'

export const metadata = { title: 'Connect an application' }

/** What the token actually reaches, in one sentence, for the person deciding. */
export const CONSENT_SCOPE_NOTICE =
  'This lets the application read ELC as you, with exactly the access your own role has. It cannot do anything you could not do yourself, and it can never reach the vault.'

type SearchParams = Promise<{ authorization_id?: string | string[] }>

const shell = (title: string, body: React.ReactNode) => (
  <main className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
    <div className="w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-sm">
      <h1 className="text-lg font-semibold text-foreground">{title}</h1>
      <div className="mt-3 space-y-3 text-sm text-muted-foreground">{body}</div>
    </div>
  </main>
)

export default async function OAuthConsentPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const raw = params.authorization_id
  const authorizationId = Array.isArray(raw) ? raw[0] : raw

  if (!authorizationId) {
    return shell(
      'Nothing to approve',
      <p>
        This page is where you approve an application that has asked to use ELC on your behalf.
        Open it from the application, not directly.
      </p>
    )
  }

  const supabase = await createServerSupabaseClient()

  // Who is signed in, and are they still here? Middleware has already refused
  // anyone with no role, so this is the active-employee check and nothing else.
  const { data: auth } = await supabase.auth.getUser()
  const email = auth.user?.email ?? null
  if (!email) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${authorizationId}`)}`)

  const { data: rows } = await supabase
    .from('employees')
    .select('name, status')
    .ilike('email', email.replace(/[\\%_]/g, '\\$&'))
    .limit(1)
  const employee = (rows ?? [])[0] as { name: string | null; status: string | null } | undefined

  if (!employee || employee.status !== 'active') {
    return shell(
      'You cannot approve this',
      <p>
        Approving an application requires an active employee record in ELC, and your account does
        not have one. If that looks wrong, ask the People &amp; Culture team to check your record.
      </p>
    )
  }

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)

  if (error || !data) {
    console.error('oauth consent: details unavailable', { code: error?.code ?? 'no_data' })
    return shell(
      'That request has expired',
      <p>
        We could not read the approval request. It may have already been used or timed out. Start
        again from the application.
      </p>
    )
  }

  // Already consented to these scopes: Supabase hands back the finished
  // redirect and there is nothing to ask.
  if (!('authorization_id' in data)) redirect(data.redirect_url)

  async function decide(formData: FormData) {
    'use server'
    const id = String(formData.get('authorization_id') ?? '')
    const approved = formData.get('decision') === 'approve'
    if (!id) redirect('/oauth/consent')

    const db = await createServerSupabaseClient()

    // The three checks above are re-run here, because a form post is a fresh
    // request and the page that rendered the buttons proves nothing about it.
    const { data: who } = await db.auth.getUser()
    const whoEmail = who.user?.email ?? null
    if (!whoEmail) redirect('/login')
    const { data: again } = await db
      .from('employees')
      .select('status')
      .ilike('email', whoEmail.replace(/[\\%_]/g, '\\$&'))
      .limit(1)
    if (((again ?? [])[0] as { status?: string } | undefined)?.status !== 'active') {
      redirect('/oauth/consent')
    }

    const result = approved
      ? await db.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      : await db.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true })

    if (result.error || !result.data?.redirect_url) {
      console.error('oauth consent: decision failed', {
        code: result.error?.code ?? 'no_redirect',
        approved,
      })
      redirect('/oauth/consent')
    }
    redirect(result.data.redirect_url)
  }

  const scopes = data.scope.split(/\s+/).filter(Boolean)

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
      <div className="w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <h1 className="text-lg font-semibold text-foreground">
              Connect {data.client.name} to ELC?
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">{email}</span>
            </p>
          </div>
        </div>

        <p className="mt-4 text-sm text-foreground">{CONSENT_SCOPE_NOTICE}</p>

        <dl className="mt-4 space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm">
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-muted-foreground">Application</dt>
            <dd className="min-w-0 break-words font-medium text-foreground">{data.client.name}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-muted-foreground">Sends you to</dt>
            <dd className="min-w-0 break-all text-foreground">{data.redirect_uri}</dd>
          </div>
          {scopes.length > 0 && (
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 text-muted-foreground">Asking for</dt>
              <dd className="min-w-0 break-words text-foreground">{scopes.join(', ')}</dd>
            </div>
          )}
        </dl>

        <p className="mt-3 text-xs text-muted-foreground">
          Check the application name and the address above. If either is not what you expected,
          choose Cancel.
        </p>

        <form className="mt-5 flex gap-2">
          <input type="hidden" name="authorization_id" value={data.authorization_id} />
          <button
            type="submit"
            name="decision"
            value="deny"
            formAction={decide}
            className="inline-flex h-9 flex-1 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            name="decision"
            value="approve"
            formAction={decide}
            className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Allow
          </button>
        </form>
      </div>
    </main>
  )
}
