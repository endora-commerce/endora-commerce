import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  permissionsNotHeld,
  type AdminUserReadPort,
  type RemoveAdminRoleOptions,
  type UpsertAdminRoleOptions,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Command, CommandActor, CommandBus } from '@endora-commerce/platform/commands';
import { AdminRole } from '../entities/admin-role.entity.js';
import { PLATFORM_ADMINISTRATOR_ROLE_CODE } from './platform-administrator-role.js';
import type { PermissionCatalogueService } from './permission-catalogue.service.js';

/**
 * AdminRoleService (T193). CRUD over AdminRole rows. Invariants:
 *
 *   - permissions referenced in `permissions` MUST be in the merged assignable
 *     catalogue (`PermissionCatalogueService`), OR be the wildcard `*` which
 *     grants full access. When `*` is present the permission set is normalised
 *     to exactly `['*']` (a role is either "full access" or an explicit list).
 *   - the bootstrap `platform_admin` role is locked to `['*']`: it always has
 *     full access and its permission set cannot be downgraded from the UI.
 *   - the `platform_admin` role cannot be deleted at all (409), assigned or not:
 *     it is the role installation guarantees.
 *   - a write made on an administrator's behalf (`options.grantor`) is held to
 *     that administrator's own permissions: a grantor without `*` may neither
 *     write a role holding a code they lack nor change or delete a role that
 *     already holds one, and may not change a role the platform or a module
 *     seeds (`platform_admin` included). A write with no grantor — a module
 *     seeding its roles, the bootstrap CLI, an upgrade step — is a platform
 *     write and is not held to any ceiling.
 *   - every write is one Command (`admin_role.upsert`, `admin_role.delete`),
 *     and its history entry carries the role's whole grant before and after —
 *     see {@link adminRoleHistoryState}.
 *   - a Role with assigned AdminUsers cannot be deleted (409); reassign or
 *     deactivate the users first. A **soft-deleted** admin still counts
 *     (issue #168): restoring the account restores its role, so the assignment
 *     survives the deletion and the role is still in use.
 */

/** Wildcard permission — grants access to every gated admin route. */
const WILDCARD = '*';

/**
 * The platform-administrator role. Its permission set is forced to the wildcard
 * on every upsert so it can never be locked out of the panel, and it is never
 * deletable — see `platform-administrator-role.ts`.
 */
const PLATFORM_ADMIN_CODE = PLATFORM_ADMINISTRATOR_ROLE_CODE;

export interface UpsertAdminRoleInput {
  code: string;
  name: string;
  permissions: string[];
  requiresTwoFactor?: boolean;
}

/**
 * Codes of seeded roles that other modules register as
 * deletion-protected. Modules call `registerSystemRoleCode(...)` from
 * their plugin to add their seeded codes to this set; once registered,
 * `remove` refuses to delete a role whose `code` is in the set with a
 * 409 ADMIN_ROLE_PROTECTED envelope (feature 016 / FR-025).
 */
const SYSTEM_ROLE_CODES = new Set<string>();

/**
 * Module-level registration for seeded role codes that should be
 * deletion-protected. Idempotent. Exposed as a top-level function so
 * modules can call it from their plugin without holding an
 * AdminRoleService instance.
 */
export function registerSystemRoleCode(code: string): void {
  SYSTEM_ROLE_CODES.add(code);
}

/**
 * The protected codes, in registration order. Published through
 * `SystemRoleCodePort` (feature 075, Phase P) so a contributor can read back
 * what the platform is protecting without reaching into this file.
 */
export function listSystemRoleCodes(): readonly string[] {
  return [...SYSTEM_ROLE_CODES];
}

/** Test helper — clears the protected-codes registry between suites. */
export function _resetSystemRoleCodesForTests(): void {
  SYSTEM_ROLE_CODES.clear();
}

/**
 * The refusal a role deletion earns from its assignees, or `null` when it has
 * none (issue #168).
 *
 * Exported and pure so the sentence's `{placeholders}` can be checked against
 * the `details` a real refusal carries — the agreement issue #161 found nothing
 * was checking, one code family over. `check:error-translations` sees that a
 * code *has* a sentence; only a test that renders one can see that the sentence
 * has anything to fill it.
 *
 * The token in `details.code` chooses the sentence, and the count fills it.
 * Both populations refuse, and they are separated because the remedy differs:
 * reassign a live admin; restore-and-reassign or purge a deleted one.
 */
export function roleInUseRefusal(live: number, deleted: number): HttpError | null {
  if (live > 0) {
    return new HttpError(
      409,
      ERROR_CODES.ADMIN_ROLE_IN_USE,
      `Cannot delete role: ${live} admin user(s) still assigned.`,
      { code: 'assigned', assigned: live },
    );
  }
  if (deleted > 0) {
    return new HttpError(
      409,
      ERROR_CODES.ADMIN_ROLE_IN_USE,
      `Cannot delete role: ${deleted} deleted admin account(s) still hold it, ` +
        `and restoring one restores the assignment.`,
      { code: 'assigned_to_deleted', deleted },
    );
  }
  return null;
}

/**
 * The refusal a seeded role's deletion earns, with the role's own code on it.
 *
 * Exported and pure for the reason {@link roleInUseRefusal} is: the sentence
 * that replaces this message carries a `{role}` placeholder, and only a test
 * that renders a **real** refusal against the bundle can see that the
 * placeholder has something to fill it (issue #161, and !1181's finding that a
 * translated sentence with no placeholder loses an interpolated value silently).
 *
 * `details.role`, never `details.code`: the latter is the refusal token the
 * envelope keys `errors.<CODE>.<token>` on, so putting a role code there would
 * send it looking for a sentence named after the role.
 */
export function protectedRoleRefusal(code: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ADMIN_ROLE_PROTECTED,
    `Cannot delete the system-protected role "${code}". Roles the platform or a module seeds are immutable.`,
    { role: code },
  );
}

/**
 * The refusal an administrator without full access earns by changing a role the
 * platform or a module seeds.
 *
 * The same code as the deletion refusal, told apart by `details.code`, which
 * keys `errors.ADMIN_ROLE_PROTECTED.modify`. A full-access administrator may
 * still rename a seeded role or set its two-factor flag, which is why this is
 * not raised for one: the seeders keep an operator's name and flag on purpose.
 */
export function protectedRoleModificationRefusal(code: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ADMIN_ROLE_PROTECTED,
    `The system-protected role "${code}" can only be changed by an administrator with full access.`,
    { role: code, code: 'modify' },
  );
}

/**
 * The refusal a role write earns when it would hand out, or change a role
 * holding, permissions the acting administrator's own role lacks.
 *
 * `details.permissions` is the missing codes as one string, so the sentence can
 * name them. Exported because `admin_users` raises the same refusal when an
 * administrator assigns such a role to an account.
 */
export function grantExceededRefusal(missing: readonly string[]): HttpError {
  const permissions = missing.join(', ');
  return new HttpError(
    403,
    ERROR_CODES.ADMIN_ROLE_GRANT_EXCEEDED,
    `Your own role does not hold these permissions, so you cannot grant them or change a role ` +
      `that holds them: ${permissions}.`,
    { permissions },
  );
}

/**
 * What a role's history entry records: the role's code and name, its whole
 * permission set and its two-factor flag. A role is a platform-global record,
 * so its values may be recorded (`specs/conventions/audit-state.md` §5), and
 * the grant is the point — the history shows exactly which codes and flags a
 * write changed.
 */
export function adminRoleHistoryState(role: Pick<AdminRole, 'code' | 'name' | 'permissions' | 'requiresTwoFactor'>): Record<string, unknown> {
  return {
    code: role.code,
    name: role.name,
    permissions: [...(role.permissions ?? [])],
    requiresTwoFactor: role.requiresTwoFactor,
  };
}

/** The actor a run without a bus hands its Command; nothing is recorded on that path. */
const NO_BUS_ACTOR: CommandActor = {
  actorAdminUserId: null,
  impersonatedCustomerAccountId: null,
  kind: 'system',
};

export class AdminRoleService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly permissionCatalogue: PermissionCatalogueService,
    /** `adminUserReadPort` — who still holds a role (feature 075, Phase C). */
    private readonly adminUsers: AdminUserReadPort,
    /**
     * The Command Bus every role write runs through (Constitution XIII). Absent
     * only in a unit test that composes nothing, where the Command runs on the
     * factory's EntityManager and records no history entry.
     */
    private readonly commandBus?: Pick<CommandBus, 'run'>,
  ) {}

  async #run<T>(command: Command<T>): Promise<T> {
    if (this.commandBus) return this.commandBus.run(command);
    const outcome = await command.run({ em: this.emFactory(), actor: NO_BUS_ACTOR });
    return outcome.result;
  }

  /**
   * Register a role code as system-protected. Called by modules at
   * plugin startup for their seeded roles. Idempotent.
   */
  registerSystemRoleCode(code: string): void {
    SYSTEM_ROLE_CODES.add(code);
  }

  async list(): Promise<AdminRole[]> {
    const em = this.emFactory();
    return em.find(AdminRole, {}, { orderBy: { name: 'asc' } });
  }

  async getById(id: string): Promise<AdminRole> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin role not found.');
    const row = await em.findOne(AdminRole, { id });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin role not found.');
    return row;
  }

  /**
   * `admin_role.upsert`. The entry's `before` is the stored role's grant, or
   * `null` for a role this write creates; its `after` is the grant written.
   * The Command is not reversible, as the write it replaced was not.
   */
  async upsertByCode(
    input: UpsertAdminRoleInput,
    options: UpsertAdminRoleOptions = {},
  ): Promise<AdminRole> {
    // The platform_admin role is always full-access; ignore any narrower
    // payload so the bootstrap super-admin can never be downgraded. Every
    // other role may opt into the wildcard or carry an explicit list.
    const permissions =
      input.code === PLATFORM_ADMIN_CODE
        ? [WILDCARD]
        : this.#normalizePermissions(input.permissions);
    // The entry names the role by id, so a role this write creates is given
    // its id before the Command runs.
    const known = await this.emFactory().findOne(AdminRole, { code: input.code });
    const objectId = known?.id ?? randomUUID();
    return this.#run<AdminRole>({
      action: 'admin_role.upsert',
      objectType: 'admin_role',
      objectId,
      run: async ({ em }) => {
        const role = await em.findOne(AdminRole, { code: input.code });
        if (options.grantor) {
          this.#assertWithinGrantorCeiling(options.grantor.permissions, input.code, role, permissions);
        }
        if (role) {
          const before = adminRoleHistoryState(role);
          role.name = input.name;
          role.permissions = permissions;
          role.requiresTwoFactor = input.requiresTwoFactor ?? role.requiresTwoFactor;
          await em.flush();
          return { result: role, before, after: adminRoleHistoryState(role) };
        }
        const created = em.create(AdminRole, {
          id: objectId,
          code: input.code,
          name: input.name,
          permissions,
          requiresTwoFactor: input.requiresTwoFactor ?? false,
        });
        try {
          await em.persist(created).flush();
        } catch (err) {
          if (err instanceof UniqueConstraintViolationException) {
            throw new HttpError(
              409,
              ERROR_CODES.ADMIN_ROLE_CODE_TAKEN,
              'A role with that code already exists.',
            );
          }
          throw err;
        }
        return { result: created, before: null, after: adminRoleHistoryState(created) };
      },
    });
  }

  /**
   * The grant ceiling for an operator write. Nothing is assigned before it
   * runs, so a refused write leaves the stored role exactly as it was.
   *
   * Checked in this order, because the first answer is the one the operator can
   * act on: a seeded role is not theirs to change at all, a role already above
   * them is not theirs to change either, and only then does the requested set
   * matter.
   */
  #assertWithinGrantorCeiling(
    grantorPermissions: readonly string[],
    code: string,
    existing: AdminRole | null,
    requested: readonly string[],
  ): void {
    if (grantorPermissions.includes(WILDCARD)) return;
    if (existing && (code === PLATFORM_ADMIN_CODE || SYSTEM_ROLE_CODES.has(code))) {
      throw protectedRoleModificationRefusal(code);
    }
    const heldNow = existing ? permissionsNotHeld(existing.permissions ?? [], grantorPermissions) : [];
    const missing = [
      ...heldNow,
      ...permissionsNotHeld(requested, grantorPermissions).filter((p) => !heldNow.includes(p)),
    ];
    if (missing.length > 0) throw grantExceededRefusal(missing);
  }

  /**
   * `admin_role.delete`. The entry's `before` is the deleted role's grant.
   *
   * Given a grantor, the deletion is held to the same ceiling as a write: a
   * grantor without `*` may not delete a role holding a code their own role
   * lacks (`ADMIN_ROLE_GRANT_EXCEEDED`), assigned or not.
   */
  async remove(id: string, options: RemoveAdminRoleOptions = {}): Promise<void> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin role not found.');
    await this.#run<void>({
      action: 'admin_role.delete',
      objectType: 'admin_role',
      objectId: id,
      run: async ({ em }) => {
        const role = await em.findOne(AdminRole, { id });
        if (!role) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin role not found.');
        // The platform-administrator role is protected by its code, not by the
        // registry: that set is filled at boot by the modules that seed a role, and
        // the role installation guarantees must not depend on a hook having run.
        if (role.code === PLATFORM_ADMIN_CODE || SYSTEM_ROLE_CODES.has(role.code)) {
          throw protectedRoleRefusal(role.code);
        }
        // A role above the grantor is not theirs to delete, as it is not theirs
        // to change. Seeded roles were refused above for everyone, so only the
        // codes the role holds are compared.
        if (options.grantor) {
          this.#assertWithinGrantorCeiling(options.grantor.permissions, role.code, role, []);
        }
        // Every assignee a restore returns, live or binned (issue #168).
        //
        // A soft delete does not release the assignment: the row keeps its
        // `admin_role_id`, and restoring the account restores the role with it. So
        // counting live assignees only made the guard pass on a role that was still
        // held — and the delete it let through hit `admin_users_admin_role_fk`
        // (`on delete restrict`) and answered 500. The operator was told the role
        // was unused, confirmed, and got a server error.
        //
        // The two populations are still counted apart, because the remedy differs:
        // reassign a live admin, purge or restore-and-reassign a deleted one. Each
        // refusal carries its token in `details.code` — that is what keys the
        // sentence — and its count, which the sentence interpolates.
        const assignees = await this.adminUsers.listByRoleId(role.id);
        const live = assignees.filter((admin) => admin.deletedAt === null).length;
        const refusal = roleInUseRefusal(live, assignees.length - live);
        if (refusal) throw refusal;
        const before = adminRoleHistoryState(role);
        await em.remove(role).flush();
        return { result: undefined, before, after: null };
      },
    });
  }

  /**
   * Validate an explicit permission list and collapse the wildcard. A list
   * containing `*` is "full access" — it normalises to exactly `['*']` and the
   * catalogue check is skipped. Otherwise every code must exist in the merged
   * catalogue, else a 400 VALIDATION_FAILED is raised.
   *
   * Issue #213 — validated against the **known** vocabulary, not the grantable
   * set. Since the grantable set became presence-filtered, the two differ
   * exactly while a module is off, and validating against the narrower one
   * would refuse to save any role that still holds a switched-off module's
   * code. Off is non-destructive and reversible; a 400 on an unrelated rename
   * is neither. See `PermissionCatalogueService.listKnownCodes`.
   */
  #normalizePermissions(permissions: string[]): string[] {
    if (permissions.includes(WILDCARD)) return [WILDCARD];
    const known = new Set(this.permissionCatalogue.listKnownCodes());
    const invalid = permissions.filter((p) => !known.has(p));
    if (invalid.length > 0) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `Unknown permission(s): ${invalid.join(', ')}`,
      );
    }
    return permissions;
  }
}
