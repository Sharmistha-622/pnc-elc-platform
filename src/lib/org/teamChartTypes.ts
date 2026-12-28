import type { TeamPerson, TeamTree, TeamTreeStats } from './teamTree'

// The team chart's data, as the server loaders (`getTeamChart.ts`) hand it to
// the client chart. Types only, so client components can import them without
// pulling in server code.

/** The card at the top of the chart. */
export type TeamChartRoot =
  | {
      kind: 'person'
      person: TeamPerson
      teamName: string | null
      directReports: number
      /** Heads the team named above. */
      isHead: boolean
    }
  | { kind: 'org'; name: string }

/** A top-level leader shown above the teams on an org chart. */
export interface TeamChartLeader {
  person: TeamPerson
  teamName: string | null
  directReports: number
  /** Heads the team named above. */
  isHead: boolean
}

/** Everything the chart needs, as plain props. */
export interface TeamChartData {
  root: TeamChartRoot
  /** Top-level managers placed between an org root and the team lanes. */
  leaders?: TeamChartLeader[]
  tree: TeamTree
  stats: TeamTreeStats
  /** Whether rows link to `/employees/[id]/profile`. */
  canOpenProfiles: boolean
  /**
   * Whether this viewer may shape the organisation from the chart: the
   * "+ Sub-team" control. `teamStructure` — Super Admin and PnC Admin — and
   * only on the org chart, which is the structure view. Every write it leads
   * to is checked again on the server; this only decides what is drawn.
   */
  canEditTeams: boolean
  /** Where this viewer's collapsed teams are remembered in the browser. */
  storageKey: string
  /** Shown above the chart when it is incomplete, e.g. before a migration. */
  notice: string | null
}

export type TeamChartResult = { ok: true; chart: TeamChartData } | { ok: false; error: string }
