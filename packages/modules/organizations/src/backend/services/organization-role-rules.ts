import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { AuditState } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { unknownCodes, type OrganizationRoleCatalogue } from './organization-role-catalogue.js';
import { canonicalRoleName } from './organization-role-name.js';
import type { OrganizationRoleRow, OrganizationRoleStore } from './organization-role-store.js';

/**
 * The rules the three `organization_role.*` Commands share
 * (`specs/170-organization-roles/` data-model §1; research R-29, R-32).
 */

/** FR-004 — custom roles per Organization; the predefined two are not counted. */
export const MAX_CUSTOM_ROLES_PER_ORGANIZATION = 50;

/** What every role Command is built with. */
export interface OrganizationRoleCommandDeps {
  readonly catalogue: OrganizationRoleCatalogue;
  readonly store: (em: EntityManager) => OrganizationRoleStore;
  /**
   * The predefined roles' labels in every enabled translation language
   * (`Administrator`, `Member`, their Polish labels and those of every other
   * enabled language, issue #2605): a custom role may not take one (R-29).
   */
  readonly reservedNames: readonly string[];
}

export function roleNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
}

/**
 * The Organization a role Command acts on, locked: absent, invisible or
 * personal all answer 404 — role management is not offered for a personal
 * Organization (spec *Edge Cases*; owner ruling PR-3).
 */
export async function lockCompanyOrganization(store: OrganizationRoleStore, organizationId: string): Promise<void> {
  const organization = await store.lockOrganization(organizationId);
  if (organization === null || organization.isPersonal) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
}

export function refuseUnknownCodes(submitted: readonly string[], catalogue: OrganizationRoleCatalogue): void {
  const unknown = unknownCodes(submitted, catalogue);
  if (unknown.length > 0) {
    throw new HttpError(
      422,
      ERROR_CODES.ORGANIZATION_PERMISSION_UNKNOWN,
      `Unknown organization permission(s): ${unknown.join(', ')}.`,
      { permissions: unknown },
    );
  }
}

/**
 * Refuses a custom-role name another custom role of the Organization already
 * uses, or that equals a predefined role's label in an enabled language — both
 * compared in the canonical form, {@link canonicalRoleName} (FR-004, R-29;
 * issue #2733) — and answers that form. Every custom role counts, a role kept
 * with `nameCollisionKept` included, so nobody adds a third to a kept pair.
 * `exceptRoleId` is the role being renamed. A name that is empty once
 * canonical — invisible characters only — is refused as an empty name is.
 *
 * Called for a new role and for a real rename only (issue #2605, #2733): a
 * save that keeps a role's stored name is not checked, so a role whose name a
 * later language reserved, or that collides with another existing role, keeps
 * working. The partial unique index is the database's second line.
 */
export async function refuseTakenName(
  store: OrganizationRoleStore,
  deps: Pick<OrganizationRoleCommandDeps, 'reservedNames'>,
  organizationId: string,
  name: string,
  exceptRoleId: string | null,
): Promise<string> {
  const canonical = canonicalRoleName(name);
  if (canonical === '') {
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Request failed validation.', [
      { path: 'name', issue: 'The role name has no visible characters.' },
    ]);
  }
  const reserved = deps.reservedNames.some((label) => canonicalRoleName(label) === canonical);
  const taken =
    reserved ||
    (await store.listInOrganization(organizationId)).some(
      (role) => role.kind === 'custom' && role.id !== exceptRoleId && role.nameNormalized === canonical,
    );
  if (taken) {
    throw new HttpError(
      409,
      ERROR_CODES.ORGANIZATION_ROLE_NAME_TAKEN,
      'Another role of this organization already has this name.',
    );
  }
  return canonical;
}

export function refuseStale(role: OrganizationRoleRow, expectedVersion: number): void {
  if (role.version !== expectedVersion) {
    throw new HttpError(
      409,
      ERROR_CODES.ORGANIZATION_ROLE_STALE,
      'This role was changed by somebody else. Reload it and try again.',
    );
  }
}

export function protectedRole(message: string): HttpError {
  return new HttpError(409, ERROR_CODES.ORGANIZATION_ROLE_PROTECTED, message);
}

/**
 * The audit snapshot of a role (R-32): its id, its kind and its sorted
 * permission codes. A custom role's name and description are the
 * Organization's free text and are never recorded — an update names them in
 * `changedFields` (`specs/conventions/audit-state.md`, D-288, O-1).
 */
export function auditRole(role: Pick<OrganizationRoleRow, 'id' | 'kind'>, permissions: readonly string[]): AuditState {
  return {
    id: role.id,
    kind: role.kind,
    permissions: [...permissions],
  };
}

/** A domain-event envelope (`EventBase`). */
export function eventEnvelope(): { eventId: string; occurredAt: string } {
  return { eventId: randomUUID(), occurredAt: new Date().toISOString() };
}
