// ============================================================================
// Seniority levels
// ----------------------------------------------------------------------------
// How senior a role is in the organisation, as a short ordered list P&C
// maintains. Used for decision rights and for reading the shape of the
// organisation.
//
// NOT a pay band. Nothing salary-linked is held in core; that lives in the
// vault (docs/vault-inventory.md). If these levels ever come to stand for
// pay, they move, and this file is the wrong place for them.
// ============================================================================

export interface SeniorityLevel {
  id: string;
  name: string;
  /** Orders the list. 1 is the most senior. Unique across the list. */
  rank: number;
  description: string | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateSeniorityLevelInput {
  name: string;
  rank: number;
  description?: string | null;
}

export interface UpdateSeniorityLevelInput {
  name?: string;
  rank?: number;
  description?: string | null;
  is_archived?: boolean;
}
