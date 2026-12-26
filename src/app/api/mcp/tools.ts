import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  queryDirectReports,
  queryFindPerson,
  queryOrgStructure,
  queryReportingChain,
  queryTeamMembers,
  type DirectorySnapshot,
} from './directory'

// ============================================================================
// Read-only MCP tool registrations for ELC Org Directory (#258)
// ----------------------------------------------------------------------------
// Exactly five tools, all read-only (`readOnlyHint: true`), and zero write
// tools. None of these handlers perform writes or RPC calls; they read the
// caller-scoped `DirectorySnapshot` and format the result as JSON text.
// ============================================================================

export const REGISTERED_MCP_TOOLS = [
  'find_person',
  'team_members',
  'direct_reports',
  'reporting_chain',
  'org_structure',
] as const

export type RegisteredMcpToolName = (typeof REGISTERED_MCP_TOOLS)[number]

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

function jsonResult(payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: message,
      },
    ],
  }
}

export function createOrgDirectoryMcpServer(
  loadSnapshot: () => Promise<DirectorySnapshot>,
): McpServer {
  const server = new McpServer({
    name: 'elc-org-directory',
    version: '1.0.0',
  })

  server.registerTool(
    'find_person',
    {
      title: 'Find person',
      description:
        'Look up active staff by name or work email (case-insensitive, partial match, up to 10 people). Returns name, work email, designation, employment type, team with full path, seniority level and rank, manager, and whether they head a team.',
      inputSchema: {
        query: z.string().min(1).max(200).describe('Name or work email (full or partial)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ query }) => {
      try {
        const snapshot = await loadSnapshot()
        return jsonResult(queryFindPerson(snapshot, query))
      } catch {
        return errorResult('The directory could not be read right now.')
      }
    },
  )

  server.registerTool(
    'team_members',
    {
      title: 'Team members',
      description:
        'List active members of a team or sub-team, matched by its name (e.g. "Platform") or full path (e.g. "Tech › Platform"). Set include_sub_teams to true to include sub-teams under it; each person carries their exact team.path.',
      inputSchema: {
        team: z.string().min(1).max(200).describe('Team name or full path (e.g. "CEO Office › Alumni Growth")'),
        include_sub_teams: z
          .boolean()
          .optional()
          .describe('Include members of sub-teams nested under this team (default: false)'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ team, include_sub_teams }) => {
      try {
        const snapshot = await loadSnapshot()
        return jsonResult(queryTeamMembers(snapshot, team, include_sub_teams ?? false))
      } catch {
        return errorResult('The directory could not be read right now.')
      }
    },
  )

  server.registerTool(
    'direct_reports',
    {
      title: 'Direct reports',
      description:
        'List the active staff who report directly to a given person (matched by name or work email).',
      inputSchema: {
        person: z.string().min(1).max(200).describe('Manager name or work email'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ person }) => {
      try {
        const snapshot = await loadSnapshot()
        return jsonResult(queryDirectReports(snapshot, person))
      } catch {
        return errorResult('The directory could not be read right now.')
      }
    },
  )

  server.registerTool(
    'reporting_chain',
    {
      title: 'Reporting chain',
      description:
        'Return the reporting chain from a person up through their manager and higher managers to the top of the active organisation.',
      inputSchema: {
        person: z.string().min(1).max(200).describe('Person name or work email'),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ person }) => {
      try {
        const snapshot = await loadSnapshot()
        return jsonResult(queryReportingChain(snapshot, person))
      } catch {
        return errorResult('The directory could not be read right now.')
      }
    },
  )

  server.registerTool(
    'org_structure',
    {
      title: 'Organisation structure',
      description:
        'Return the full team and sub-team hierarchy with each team’s full path, parent team, what the team does, team head, direct member count, and rolled-up headcount.',
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      try {
        const snapshot = await loadSnapshot()
        return jsonResult(queryOrgStructure(snapshot))
      } catch {
        return errorResult('The team structure could not be read right now.')
      }
    },
  )

  return server
}
