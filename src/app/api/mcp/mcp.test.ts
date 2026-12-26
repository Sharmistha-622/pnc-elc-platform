import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { User } from '@supabase/supabase-js'
import { GET as getProtectedResource } from '@/app/.well-known/oauth-protected-resource/route'
import { GET as getProtectedResourcePath } from '@/app/.well-known/oauth-protected-resource/api/mcp/route'
import type { DirectoryLookupClient } from './auth'
import type { RawDepartmentRow, RawDirectoryRow } from './directory'
import { InMemoryFixedWindowLimiter, MCP_LIMIT_PER_MINUTE } from './rate-limit'
import { handleMcpRequest } from './route'

// ============================================================================
// Org-directory MCP server tests (#258)
// ----------------------------------------------------------------------------
// All fixtures use invented colleagues and `example.com` domains (REVIEW.md §3,
// rules/disclosure.md §6).
// ============================================================================

const EXPECTED_PERSON_KEYS = [
  'designation',
  'employment_type',
  'heads_team',
  'manager',
  'name',
  'seniority_level',
  'team',
  'work_email',
]

const EXPECTED_TEAM_NODE_KEYS = [
  'description',
  'head',
  'headcount',
  'member_count',
  'name',
  'parent',
  'path',
  'sub_teams',
]

const DEPARTMENTS: RawDepartmentRow[] = [
  {
    id: 'dept-ceo',
    name: 'CEO Office',
    parent_id: null,
    head_of_department_id: 'emp-asha',
    is_archived: false,
  },
  {
    id: 'dept-alumni',
    name: 'Alumni Growth',
    parent_id: 'dept-ceo',
    head_of_department_id: 'emp-meera',
    is_archived: false,
  },
  {
    id: 'dept-tech',
    name: 'Tech',
    parent_id: null,
    head_of_department_id: 'emp-rohan',
    is_archived: false,
    description: '  Engineering and platform services.  ', // Trimmed on the way out.
  },
  {
    id: 'dept-platform',
    name: 'Platform',
    parent_id: 'dept-tech',
    head_of_department_id: 'emp-gone', // Exited head — must resolve to null!
    is_archived: false,
    description: '   ', // Blank is reported as null, never as an empty string.
  },
  {
    id: 'dept-ops',
    name: 'Operations',
    parent_id: null,
    head_of_department_id: null,
    is_archived: false,
  },
  {
    id: 'dept-ops-platform',
    name: 'Platform',
    parent_id: 'dept-ops',
    head_of_department_id: null,
    is_archived: false,
  },
  {
    id: 'dept-archived',
    name: 'Retired Team',
    parent_id: null,
    head_of_department_id: 'emp-asha',
    is_archived: true,
  },
]

// Raw rows deliberately include extra columns from `public.directory` (and
// hypothetical future columns) to prove `toDirectoryPerson` drops all of them.
const DIRECTORY_ROWS: (RawDirectoryRow & Record<string, unknown>)[] = [
  {
    id: 'emp-asha',
    name: 'Asha Rao',
    email: 'asha@org.example.com',
    status: 'active',
    manager_id: null,
    department_id: 'dept-ceo',
    team: 'CEO Office',
    designation: 'Chief Executive',
    seniority_level: 'Leadership',
    seniority_rank: 1,
    employee_type_id: 'fte-id',
    joining_date: '2023-01-10',
    employee_code: 'EMP-001',
  },
  {
    id: 'emp-meera',
    name: 'Meera Nair',
    email: 'meera@org.example.com',
    status: 'active',
    manager_id: 'emp-asha',
    department_id: 'dept-alumni',
    team: 'Alumni Growth',
    designation: 'Program Lead',
    seniority_level: 'Lead',
    seniority_rank: 2,
    employee_type_id: 'fte-id',
    employment_type: '  Full-Time Employee (FTE)  ', // Trimmed on the way out.
  },
  {
    id: 'emp-rohan',
    name: 'Rohan Das',
    email: 'rohan@org.example.com',
    status: 'active',
    manager_id: 'emp-asha',
    department_id: 'dept-tech',
    team: 'Tech',
    designation: 'Engineering Lead',
    seniority_level: 'Lead',
    seniority_rank: 2,
  },
  {
    id: 'emp-kiran',
    name: 'Kiran Sen',
    email: 'kiran@org.example.com',
    status: 'active',
    manager_id: 'emp-rohan',
    department_id: 'dept-platform',
    team: 'Platform',
    designation: 'Platform Engineer',
    seniority_level: 'Associate',
    seniority_rank: 4,
  },
  {
    id: 'emp-kiran-ops',
    name: 'Kiran Verma',
    email: 'kiran.v@org.example.com',
    status: 'active',
    manager_id: 'emp-gone', // Exited manager — manager must resolve to null!
    department_id: 'dept-ops-platform',
    team: 'Platform',
    designation: 'Operations Coordinator',
    seniority_level: null,
    seniority_rank: null,
  },
  {
    id: 'emp-gone',
    name: 'Vikram Sethi',
    email: 'vikram@org.example.com',
    status: 'exited',
    manager_id: 'emp-asha',
    department_id: 'dept-platform',
    team: 'Platform',
    designation: 'Former Lead',
    seniority_level: 'Lead',
    seniority_rank: 2,
  },
]

function fakeUser(email: string, role: string = 'employee', extraMeta: Record<string, unknown> = {}): User {
  return {
    id: `uid-${email}`,
    email,
    app_metadata: { role, ...extraMeta },
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
  } as User
}

interface MockDbOptions {
  usersByToken?: Record<string, User | null>
  directoryRows?: RawDirectoryRow[]
  departmentRows?: RawDepartmentRow[]
  rpcResult?: { data: unknown; error: { code?: string; message?: string } | null }
}

function createMockClientFactory(opts: MockDbOptions = {}) {
  const usersByToken = opts.usersByToken ?? {
    'valid-token': fakeUser('kiran@org.example.com', 'employee'),
  }
  const directoryRows = opts.directoryRows ?? DIRECTORY_ROWS
  const departmentRows = opts.departmentRows ?? DEPARTMENTS
  const rpcResult = opts.rpcResult ?? { data: { allowed: true, retry_after: 0 }, error: null }

  return (token: string): DirectoryLookupClient => ({
    auth: {
      async getUser(jwt?: string) {
        const lookup = jwt ?? token
        const user = usersByToken[lookup] ?? null
        if (!user) {
          return { data: { user: null }, error: { code: 'bad_jwt', message: 'Invalid JWT' } }
        }
        return { data: { user }, error: null }
      },
    },
    from(relation: string) {
      if (relation === 'directory') {
        let filtered = [...directoryRows]
        const builder = {
          select() {
            return builder
          },
          ilike(col: string, pattern: string) {
            const unescaped = pattern.replace(/\\([%_\\])/g, '$1').toLowerCase()
            filtered = filtered.filter((r) => {
              const val = (r as unknown as Record<string, unknown>)[col]
              return typeof val === 'string' && val.toLowerCase() === unescaped
            })
            return builder
          },
          async limit(n: number) {
            return { data: filtered.slice(0, n), error: null }
          },
          then(
            onFulfilled?: ((value: { data: RawDirectoryRow[]; error: null }) => unknown) | null,
          ) {
            return Promise.resolve({ data: filtered, error: null }).then(onFulfilled ?? undefined)
          },
        }
        return builder as unknown as ReturnType<DirectoryLookupClient['from']>
      }

      if (relation === 'departments') {
        const builder = {
          select() {
            return Promise.resolve({ data: [...departmentRows], error: null })
          },
        }
        return builder as unknown as ReturnType<DirectoryLookupClient['from']>
      }

      throw new Error(`Unexpected table queried: ${relation}`)
    },
    async rpc(fn: string) {
      if (fn !== 'consume_mcp_rate_limit') {
        throw new Error(`Unexpected RPC called: ${fn}`)
      }
      return rpcResult
    },
  })
}

function mcpPostRequest(body: unknown, token?: string | null, rawAuthHeader?: string): Request {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  if (rawAuthHeader !== undefined) {
    headers.Authorization = rawAuthHeader
  } else if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  return new Request('https://elc.example.com/api/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function assertExactPersonShape(person: unknown) {
  expect(person).toBeTruthy()
  expect(typeof person).toBe('object')
  const record = person as Record<string, unknown>
  expect(Object.keys(record).sort()).toEqual(EXPECTED_PERSON_KEYS)

  if (record.team !== null) {
    expect(Object.keys(record.team as object).sort()).toEqual(['name', 'path'])
  }
  if (record.seniority_level !== null) {
    expect(Object.keys(record.seniority_level as object).sort()).toEqual(['name', 'rank'])
  }
  if (record.manager !== null) {
    expect(Object.keys(record.manager as object).sort()).toEqual(['name', 'work_email'])
  }
}

describe('OAuth Protected Resource Metadata discovery', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
  })

  it('advertises `/api/mcp` and the `/auth/v1` Supabase OAuth issuer on both RFC 9728 paths', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example-project.supabase.co/'

    const rootRes = getProtectedResource(
      new Request('https://elc.example.com/.well-known/oauth-protected-resource'),
    )
    expect(rootRes.status).toBe(200)
    const rootJson = await rootRes.json()
    expect(rootJson).toEqual({
      resource: 'https://elc.example.com/api/mcp',
      authorization_servers: ['https://example-project.supabase.co/auth/v1'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'email', 'profile'],
      resource_name: 'ELC Org Directory',
    })

    const subPathRes = getProtectedResourcePath(
      new Request('https://elc.example.com/.well-known/oauth-protected-resource/api/mcp'),
    )
    expect(subPathRes.status).toBe(200)
    expect(await subPathRes.json()).toEqual(rootJson)
  })
})

describe('/api/mcp authentication and active-staff refusals', () => {
  const prevDomains = process.env.ALLOWED_EMAIL_DOMAINS

  beforeEach(() => {
    process.env.ALLOWED_EMAIL_DOMAINS = 'org.example.com'
  })

  afterEach(() => {
    if (prevDomains === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS
    else process.env.ALLOWED_EMAIL_DOMAINS = prevDomains
  })

  const pingBody = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }

  it('1. refuses a request with no token (401 + RFC 9728 WWW-Authenticate)', async () => {
    const res = await handleMcpRequest(mcpPostRequest(pingBody, null), {
      clientFactory: createMockClientFactory(),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain(
      'resource_metadata="https://elc.example.com/.well-known/oauth-protected-resource"',
    )
  })

  it('2. refuses a malformed header or invalid token (401 + WWW-Authenticate)', async () => {
    const badScheme = await handleMcpRequest(mcpPostRequest(pingBody, null, 'Basic dXNlcjpwYXNz'), {
      clientFactory: createMockClientFactory(),
    })
    expect(badScheme.status).toBe(401)

    const badJwt = await handleMcpRequest(mcpPostRequest(pingBody, 'bogus-jwt'), {
      clientFactory: createMockClientFactory(),
    })
    expect(badJwt.status).toBe(401)
    expect(badJwt.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
  })

  it('3. refuses a valid Google token from outside the organisation domain (403)', async () => {
    // Also check against the default `navgurukul.org` allowlist when env is unset.
    delete process.env.ALLOWED_EMAIL_DOMAINS
    const factory = createMockClientFactory({
      usersByToken: {
        'outside-token': fakeUser('outsider@example.com', 'super_admin'),
      },
    })
    const res = await handleMcpRequest(mcpPostRequest(pingBody, 'outside-token'), {
      clientFactory: factory,
    })
    expect(res.status).toBe(403)
  })

  it('4. refuses an organisation account that has no employee record (403)', async () => {
    const factory = createMockClientFactory({
      usersByToken: {
        'advisor-token': fakeUser('advisor@org.example.com', 'employee'),
      },
    })
    const res = await handleMcpRequest(mcpPostRequest(pingBody, 'advisor-token'), {
      clientFactory: factory,
    })
    expect(res.status).toBe(403)
  })

  it('5. refuses an exited employee with the exact same message as a missing record (403)', async () => {
    const factory = createMockClientFactory({
      usersByToken: {
        'missing-token': fakeUser('advisor@org.example.com', 'employee'),
        'exited-token': fakeUser('vikram@org.example.com', 'pnc_admin'),
      },
    })
    const missingRes = await handleMcpRequest(mcpPostRequest(pingBody, 'missing-token'), {
      clientFactory: factory,
    })
    const exitedRes = await handleMcpRequest(mcpPostRequest(pingBody, 'exited-token'), {
      clientFactory: factory,
    })
    expect(exitedRes.status).toBe(403)
    expect(await exitedRes.json()).toEqual(await missingRes.json())
  })

  it('6. refuses a candidate or pre-joiner session token (403)', async () => {
    const factory = createMockClientFactory({
      usersByToken: {
        'candidate-token': fakeUser('kiran@org.example.com', 'candidate'),
      },
    })
    const res = await handleMcpRequest(mcpPostRequest(pingBody, 'candidate-token'), {
      clientFactory: factory,
    })
    expect(res.status).toBe(403)
  })

  it('challenges unauthenticated GET with 401 and answers authenticated GET with 405', async () => {
    const unauthGet = await handleMcpRequest(new Request('https://elc.example.com/api/mcp'), {
      clientFactory: createMockClientFactory(),
    })
    expect(unauthGet.status).toBe(401)
    expect(unauthGet.headers.get('WWW-Authenticate')).toContain('resource_metadata=')

    const authGet = await handleMcpRequest(
      new Request('https://elc.example.com/api/mcp', {
        headers: { Authorization: 'Bearer valid-token' },
      }),
      { clientFactory: createMockClientFactory() },
    )
    expect(authGet.status).toBe(405)
    expect(authGet.headers.get('Allow')).toBe('POST, OPTIONS')
  })
})

describe('/api/mcp tools, read-only annotations, and exact output shapes', () => {
  const prevDomains = process.env.ALLOWED_EMAIL_DOMAINS

  beforeEach(() => {
    process.env.ALLOWED_EMAIL_DOMAINS = 'org.example.com'
  })

  afterEach(() => {
    if (prevDomains === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS
    else process.env.ALLOWED_EMAIL_DOMAINS = prevDomains
  })

  async function callTool(name: string, args: Record<string, unknown> = {}, rows?: RawDirectoryRow[]) {
    const res = await handleMcpRequest(
      mcpPostRequest(
        {
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/call',
          params: { name, arguments: args },
        },
        'valid-token',
      ),
      {
        clientFactory: createMockClientFactory({ directoryRows: rows }),
      },
    )
    expect(res.status).toBe(200)
    const rpc = (await res.json()) as {
      result: { isError?: boolean; content: { type: string; text: string }[] }
    }
    expect(rpc.result.isError).toBeUndefined()
    return JSON.parse(rpc.result.content[0].text)
  }

  it('registers the exact five tools, every one marked readOnlyHint: true', async () => {
    const res = await handleMcpRequest(
      mcpPostRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, 'valid-token'),
      { clientFactory: createMockClientFactory() },
    )
    expect(res.status).toBe(200)
    const payload = (await res.json()) as {
      result: {
        tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[]
      }
    }
    const tools = payload.result.tools
    expect(tools.map((t) => t.name)).toEqual([
      'find_person',
      'team_members',
      'direct_reports',
      'reporting_chain',
      'org_structure',
    ])
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true)
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false)
    }
  })

  it('find_person returns only the 8 permitted fields, hides exited staff, and caps at 10', async () => {
    const found = await callTool('find_person', { query: 'meera' })
    expect(found.matches).toHaveLength(1)
    assertExactPersonShape(found.matches[0])
    expect(found.matches[0]).toEqual({
      name: 'Meera Nair',
      work_email: 'meera@org.example.com',
      designation: 'Program Lead',
      employment_type: 'Full-Time Employee (FTE)',
      team: { name: 'Alumni Growth', path: 'CEO Office \u203a Alumni Growth' },
      seniority_level: { name: 'Lead', rank: 2 },
      manager: { name: 'Asha Rao', work_email: 'asha@org.example.com' },
      heads_team: 'CEO Office \u203a Alumni Growth',
    })

    // Exited colleague returns empty matches — never "they have left".
    const exitedLookup = await callTool('find_person', { query: 'vikram' })
    expect(exitedLookup).toEqual({ matches: [], total_matches: 0, truncated: false })

    // Cap at 10 matches when more than 10 active colleagues match.
    const manyRows: RawDirectoryRow[] = [
      ...DIRECTORY_ROWS,
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `emp-extra-${idx}`,
        name: `Sample Member ${idx + 1}`,
        email: `sample${idx + 1}@org.example.com`,
        status: 'active',
        manager_id: 'emp-asha',
        department_id: 'dept-tech',
        designation: 'Member',
      })),
    ]
    const capped = await callTool('find_person', { query: 'Sample Member' }, manyRows)
    expect(capped.matches).toHaveLength(10)
    expect(capped.total_matches).toBe(12)
    expect(capped.truncated).toBe(true)
    for (const person of capped.matches) assertExactPersonShape(person)
  })

  it('team_members resolves by name or full path, respects include_sub_teams, and flags ambiguous names', async () => {
    const parentOnly = await callTool('team_members', { team: 'CEO Office' })
    expect(parentOnly.status).toBe('ok')
    expect(parentOnly.members.map((m: { name: string }) => m.name)).toEqual(['Asha Rao'])
    for (const m of parentOnly.members) assertExactPersonShape(m)

    const withSubs = await callTool('team_members', { team: 'CEO Office', include_sub_teams: true })
    expect(withSubs.members.map((m: { name: string }) => m.name)).toEqual(['Asha Rao', 'Meera Nair'])
    for (const m of withSubs.members) assertExactPersonShape(m)

    // Two sub-teams are called "Platform": short name is ambiguous, full path resolves cleanly.
    const ambiguous = await callTool('team_members', { team: 'Platform' })
    expect(ambiguous.status).toBe('ambiguous')
    expect(ambiguous.matching_teams).toEqual([
      { name: 'Platform', path: 'Operations \u203a Platform' },
      { name: 'Platform', path: 'Tech \u203a Platform' },
    ])

    const byPath = await callTool('team_members', { team: 'Tech > Platform' })
    expect(byPath.status).toBe('ok')
    expect(byPath.team).toEqual({ name: 'Platform', path: 'Tech \u203a Platform' })
    // Exited member (`emp-gone`) is excluded!
    expect(byPath.members.map((m: { name: string }) => m.name)).toEqual(['Kiran Sen'])
    assertExactPersonShape(byPath.members[0])
  })

  it('direct_reports lists active direct reports only and shares ambiguity handling', async () => {
    const ashaReports = await callTool('direct_reports', { person: 'asha@org.example.com' })
    expect(ashaReports.status).toBe('ok')
    assertExactPersonShape(ashaReports.person)
    // Exited report `Vikram Sethi` is excluded.
    expect(ashaReports.direct_reports.map((r: { name: string }) => r.name)).toEqual([
      'Meera Nair',
      'Rohan Das',
    ])
    for (const r of ashaReports.direct_reports) assertExactPersonShape(r)

    const ambiguousPerson = await callTool('direct_reports', { person: 'Kiran' })
    expect(ambiguousPerson.status).toBe('ambiguous')
    expect(ambiguousPerson.matches).toHaveLength(2)
    for (const candidate of ambiguousPerson.matches) assertExactPersonShape(candidate)
  })

  it('reporting_chain walks up to the top, stops at exited managers, and breaks cycles', async () => {
    const chain = await callTool('reporting_chain', { person: 'Kiran Sen' })
    expect(chain.status).toBe('ok')
    expect(chain.chain.map((p: { name: string }) => p.name)).toEqual([
      'Kiran Sen',
      'Rohan Das',
      'Asha Rao',
    ])
    for (const p of chain.chain) assertExactPersonShape(p)

    // Kiran Verma's manager (`emp-gone`) exited, so the chain stops cleanly with manager: null.
    const exitedMgrChain = await callTool('reporting_chain', { person: 'kiran.v@org.example.com' })
    expect(exitedMgrChain.chain).toHaveLength(1)
    expect(exitedMgrChain.chain[0].manager).toBeNull()
    assertExactPersonShape(exitedMgrChain.chain[0])

    // Cycle safety: A -> B -> A terminates without duplicating either person.
    const cyclicRows: RawDirectoryRow[] = [
      { ...DIRECTORY_ROWS[0], id: 'emp-a', name: 'Alpha One', email: 'kiran@org.example.com', manager_id: 'emp-b' },
      { ...DIRECTORY_ROWS[1], id: 'emp-b', name: 'Beta Two', email: 'beta@org.example.com', manager_id: 'emp-a' },
    ]
    const cyclic = await callTool('reporting_chain', { person: 'Alpha One' }, cyclicRows)
    expect(cyclic.chain.map((p: { name: string }) => p.name)).toEqual(['Alpha One', 'Beta Two'])
    for (const p of cyclic.chain) assertExactPersonShape(p)
  })

  it('org_structure returns the team tree, active heads, and rolled-up counts without listing members', async () => {
    const org = await callTool('org_structure')
    expect(Object.keys(org)).toEqual(['teams'])

    const checkNode = (node: Record<string, unknown>) => {
      expect(Object.keys(node).sort()).toEqual(EXPECTED_TEAM_NODE_KEYS)
      if (node.head !== null) {
        expect(Object.keys(node.head as object).sort()).toEqual(['name', 'work_email'])
      }
      for (const sub of node.sub_teams as Record<string, unknown>[]) checkNode(sub)
    }
    for (const root of org.teams) checkNode(root)

    // Archived team is omitted.
    expect(org.teams.map((t: { name: string }) => t.name)).toEqual([
      'CEO Office',
      'Operations',
      'Tech',
    ])

    const tech = org.teams.find((t: { name: string }) => t.name === 'Tech')
    expect(tech).toEqual({
      name: 'Tech',
      path: 'Tech',
      parent: null,
      description: 'Engineering and platform services.',
      head: { name: 'Rohan Das', work_email: 'rohan@org.example.com' },
      member_count: 1,
      headcount: 2, // Rohan + Kiran Sen (exited Vikram excluded!)
      sub_teams: [
        {
          name: 'Platform',
          path: 'Tech \u203a Platform',
          parent: 'Tech',
          description: null,
          head: null, // Exited head `emp-gone` suppressed!
          member_count: 1,
          headcount: 1,
          sub_teams: [],
        },
      ],
    })
  })
})

describe('/api/mcp rate limiting', () => {
  const prevDomains = process.env.ALLOWED_EMAIL_DOMAINS

  beforeEach(() => {
    process.env.ALLOWED_EMAIL_DOMAINS = 'org.example.com'
  })

  afterEach(() => {
    if (prevDomains === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS
    else process.env.ALLOWED_EMAIL_DOMAINS = prevDomains
  })

  const pingBody = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }

  it('returns 429 with Retry-After when the database rate-limit RPC denies the call', async () => {
    const factory = createMockClientFactory({
      rpcResult: { data: { allowed: false, retry_after: 37 }, error: null },
    })
    const res = await handleMcpRequest(mcpPostRequest(pingBody, 'valid-token'), {
      clientFactory: factory,
    })
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('37')
  })

  it('allows 60 calls in a minute and refuses the 61st call with 429 and Retry-After', async () => {
    const limiter = new InMemoryFixedWindowLimiter()
    const fixedNow = 1_735_128_015_000 // 15s into a minute window
    const factory = createMockClientFactory({
      rpcResult: { data: null, error: { code: 'PGRST202', message: 'RPC not yet applied' } },
    })

    for (let i = 1; i <= MCP_LIMIT_PER_MINUTE; i++) {
      const okRes = await handleMcpRequest(mcpPostRequest(pingBody, 'valid-token'), {
        clientFactory: factory,
        fallbackLimiter: limiter,
        nowMs: () => fixedNow,
      })
      expect(okRes.status, `call #${i}`).toBe(200)
    }

    const overRes = await handleMcpRequest(mcpPostRequest(pingBody, 'valid-token'), {
      clientFactory: factory,
      fallbackLimiter: limiter,
      nowMs: () => fixedNow,
    })
    expect(overRes.status).toBe(429)
    expect(overRes.headers.get('Retry-After')).toBe('45')
  })
})
