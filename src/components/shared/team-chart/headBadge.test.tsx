import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { teamHue } from '@/lib/org/teamPalette'
import type { TeamPerson } from '@/lib/org/teamTree'

import { LeaderCard } from './LeaderCard'
import { PersonRow } from './PersonRow'
import { RootCard } from './RootCard'
import { TeamChartProvider, type TeamChartState } from './TeamChartContext'

// Made-up people only: the repository is public.

const PERSON: TeamPerson = {
  id: 'p1',
  name: 'Asha Rao',
  departmentId: 'ops',
  subtitle: 'Team member',
  email: null,
  avatarUrl: null,
  managerId: null,
}

const state = (canOpenProfiles: boolean): TeamChartState => ({
  isCollapsed: () => false,
  setTeamOpen: () => {},
  matchedPeople: new Set(),
  matchedTeams: new Set(),
  activeMatch: null,
  canOpenProfiles,
  canEditTeams: false,
})

const render = (node: ReactNode, canOpenProfiles = true) =>
  renderToStaticMarkup(<TeamChartProvider value={state(canOpenProfiles)}>{node}</TeamChartProvider>)

/** The markup's text, as a screen reader would join it. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, '')

const row = (isHead: boolean, canOpenProfiles = true) =>
  render(<PersonRow person={PERSON} teamName="Operations" hue={teamHue(0)} isHead={isHead} />, canOpenProfiles)

describe('the Head badge', () => {
  it('names the team it is head of, in words', () => {
    expect(textOf(row(true))).toContain('Head of Operations')
    expect(textOf(row(false))).not.toContain('Head')
  })

  // aria-label replaces the content, so the badge must be repeated in it.
  it('is in the name of the row that is a button', () => {
    expect(row(true, false)).toContain('aria-label="Asha Rao, Head of Operations, Team member"')
    expect(row(false, false)).toContain('aria-label="Asha Rao, Team member"')
  })

  it('marks a leader card', () => {
    const leader = { person: PERSON, teamName: 'Operations', directReports: 2 }
    expect(textOf(render(<LeaderCard leader={{ ...leader, isHead: true }} />))).toContain('Head of Operations')
    expect(textOf(render(<LeaderCard leader={{ ...leader, isHead: false }} />))).not.toContain('Head')
  })

  it('marks the viewer on their own root card', () => {
    const root = { kind: 'person' as const, person: PERSON, teamName: 'Operations', directReports: 2 }
    const html = (isHead: boolean) => renderToStaticMarkup(<RootCard root={{ ...root, isHead }} teamCount={1} peopleCount={3} />)
    expect(textOf(html(true))).toContain('Head of Operations')
    expect(textOf(html(false))).not.toContain('Head')
  })
})
