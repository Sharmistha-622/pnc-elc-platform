import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { syncEmployeeDepartment } from './syncDepartment'

// The employees and departments tables, with LIKE matched the way Postgres
// matches it (`_` and `%` are wildcards unless escaped with `\`).

type Row = {
  id: string
  email: string
  team: string | null
  team_id: string | null
  department_id: string | null
}

const state = {
  employees: [] as Row[],
  departments: [] as { id: string; name: string }[],
  queriedTables: [] as string[],
  departmentError: null as null | { code: string; message: string },
  lookupError: null as null | { code: string; message: string },
  updateError: null as null | { code: string; message: string },
}

function likeToRegex(pattern: string): RegExp {
  let out = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    else if (c === '%') out += '.*'
    else if (c === '_') out += '.'
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

const admin = {
  from: (table: string) => {
    state.queriedTables.push(table)
    if (table === 'departments') {
      return {
        select: async () =>
          state.departmentError
            ? { data: null, error: state.departmentError }
            : { data: state.departments, error: null },
      }
    }
    if (table === 'teams') {
      throw new Error('syncEmployeeDepartment must not query the legacy teams table')
    }
    return {
      select: () => ({
        ilike: async (_col: string, pattern: string) =>
          state.lookupError
            ? { data: null, error: state.lookupError }
            : { data: state.employees.filter((e) => likeToRegex(pattern).test(e.email)).map((e) => ({ id: e.id })), error: null },
      }),
      update: (values: Partial<Row>) => ({
        in: async (_col: string, ids: string[]) => {
          if (state.updateError) return { error: state.updateError }
          state.employees.filter((e) => ids.includes(e.id)).forEach((e) => Object.assign(e, values))
          return { error: null }
        },
      }),
    }
  },
} as unknown as SupabaseClient

const ID = '00000000-0000-4000-8000-000000000003'
const teamOf = (email: string) => state.employees.find((e) => e.email === email)?.team

beforeEach(() => {
  state.employees = [
    { id: 'e-1', email: 'First_Last@example.com', team: null, team_id: null, department_id: null },
    { id: 'e-2', email: 'firstxlast@example.com', team: 'Growth', team_id: null, department_id: 'd-growth' },
    { id: ID, email: 'directory@example.com', team: null, team_id: null, department_id: null },
  ]
  state.departments = [
    { id: 'd-1', name: 'Finance' },
    { id: 'd-2', name: 'Alumni Growth' },
  ]
  state.queriedTables = []
  state.departmentError = null
  state.lookupError = null
  state.updateError = null
})

describe('syncEmployeeDepartment', () => {
  it('resolves department_id from departments by name (case-insensitive) without querying teams', async () => {
    expect(await syncEmployeeDepartment(admin, { email: ' first_last@EXAMPLE.com ', department: '  finance ' })).toEqual({ ok: true })
    expect(state.employees[0]).toMatchObject({ team: 'finance', department_id: 'd-1' })
    expect(state.queriedTables).toContain('departments')
    expect(state.queriedTables).not.toContain('teams')
  })

  it('uses an explicit departmentId directly without querying departments', async () => {
    expect(
      await syncEmployeeDepartment(admin, {
        email: 'first_last@example.com',
        department: 'Alumni Growth',
        departmentId: 'd-2',
      }),
    ).toEqual({ ok: true })
    expect(state.employees[0]).toMatchObject({ team: 'Alumni Growth', department_id: 'd-2' })
    expect(state.queriedTables).not.toContain('departments')
  })

  it('matches the email exactly: an underscore is not a wildcard', async () => {
    await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'CEO Office' })
    expect(teamOf('First_Last@example.com')).toBe('CEO Office')
    expect(teamOf('firstxlast@example.com')).toBe('Growth')
  })

  it('treats filter syntax in an email as part of the address', async () => {
    await syncEmployeeDepartment(admin, { email: 'x@example.com,id.eq.e-2', department: 'CEO Office' })
    expect(state.employees.map((e) => e.team)).toEqual([null, 'Growth', null])
  })

  it('writes the name and clears department_id when no departments row matches', async () => {
    state.employees[0].department_id = 'd-1'
    await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'CEO Office' })
    expect(state.employees[0]).toMatchObject({ team: 'CEO Office', department_id: null })
  })

  it('clears team, department_id, and legacy team_id for "None"', async () => {
    state.employees[0].team = 'Finance'
    state.employees[0].department_id = 'd-1'
    state.employees[0].team_id = 'legacy-t-1'
    await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'None' })
    expect(state.employees[0]).toMatchObject({ team: null, department_id: null, team_id: null })
    expect(state.queriedTables).not.toContain('departments')
  })

  it('also updates the record with the given employee id', async () => {
    await syncEmployeeDepartment(admin, { email: 'someone@example.com', employeeId: ID, department: 'Finance' })
    expect(state.employees[2]).toMatchObject({ team: 'Finance', department_id: 'd-1' })
    await syncEmployeeDepartment(admin, { email: 'someone@example.com', employeeId: 'not-a-uuid', department: 'Alumni Growth' })
    expect(state.employees[2]).toMatchObject({ team: 'Finance', department_id: 'd-1' })
  })

  it('succeeds without a change when there is no record', async () => {
    expect(await syncEmployeeDepartment(admin, { email: 'nobody@example.com', department: 'Finance' })).toEqual({ ok: true })
  })

  it('reports a failed department lookup, employee lookup, or write without passing the database message on', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.departmentError = { code: '42501', message: 'secret detail' }
    expect(await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'Finance' })).toEqual({
      ok: false,
      error: 'The employee record could not be updated.',
    })
    state.departmentError = null
    state.lookupError = { code: '42501', message: 'secret detail' }
    expect(await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'Finance' })).toEqual({
      ok: false,
      error: 'The employee record could not be updated.',
    })
    state.lookupError = null
    state.updateError = { code: '42501', message: 'secret detail' }
    expect((await syncEmployeeDepartment(admin, { email: 'first_last@example.com', department: 'Finance' })).ok).toBe(false)
    expect(JSON.stringify(errors.mock.calls)).not.toContain('secret detail')
    errors.mockRestore()
  })
})
