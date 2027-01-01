import type { EntityManager } from '@mikro-orm/postgresql';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ERROR_CODES,
  normalizeEmailAddress,
  ADMIN_PERMISSION_WILDCARD,
  permissionsNotHeld,
  type AdminAuthenticationOrigin,
  type AdminAuthenticationThrottlePort,
  type AdminRolePort,
  type AdminRoleRecord,
  type AuthSessionPort,
  type MfaAdminEnforcementPort,
  type MfaLoginPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import { escapeLikePattern } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { hashPassword, verifyPassword } from '@endora-commerce/platform/kernel';
import { randomUUID } from 'node:crypto';
import { AdminUser } from '../entities/admin-user.entity.js';
import type {
  Command,
  CommandActor,
  CommandBus,
  CommandContext,
} from '@endora-commerce/platform/commands';

/**
 * AdminUserService (T193 / FR-080..FR-083). Backs the admin panel's
 * Users & Roles module. Mutations are gated by `admin_users:manage` at the
 * route layer, and every peer write is held to the acting administrator's own
 * permissions here (see {@link AdminActorAuthority}); beyond that it focuses
 * on data integrity:
 *
 *   - email uniqueness (DB partial unique enforces, mapped to 409)
 *   - an account always holds a role: creating one without, or clearing the
 *     role of one that has it, is refused (`ADMIN_USER_ROLE_REQUIRED`)
 *   - role existence on assignment
 *   - password rehash on create, on self-rotation (which requires the current
 *     password), and on a peer reset
 *   - soft delete via `deletedAt`; status flip is the everyday lever
 *   - the account's sessions are revoked whenever what they stood for is
 *     withdrawn: all of them on a peer reset, a deactivation and a delete, all
 *     but the calling one on a self-service password change
 */

/**
 * The permissions of the administrator a peer write is made by.
 *
 * `admin_users:manage` opens the Users screen; it does not by itself say how
 * far its holder reaches. An administrator without the wildcard may assign
 * only a role whose permissions they hold themselves, and may not change, set
 * the password of, deactivate or delete an account whose role holds a
 * permission they lack. The reach of `admin_users:manage` is thereby bounded
 * by the rest of its holder's role.
 */
export interface AdminActorAuthority {
  readonly permissions: readonly string[];
}

/**
 * The refusal an administrator earns by assigning a role whose permissions they
 * do not all hold. The code is `admin_roles`' — the same refusal a role write
 * beyond the actor's permissions earns there — and is built here because a
 * module does not import another's internals.
 */
function roleGrantExceededRefusal(missing: readonly string[]): HttpError {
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
 * The refusal an administrator earns by acting on an account whose role holds
 * permissions they lack.
 */
export function adminUserOutranksActorRefusal(missing: readonly string[]): HttpError {
  const permissions = missing.join(', ');
  return new HttpError(
    403,
    ERROR_CODES.ADMIN_USER_OUTRANKS_ACTOR,
    `This account's role holds permissions your own role does not (${permissions}), so you ` +
      `cannot change it, set its password, deactivate it or delete it.`,
    { permissions },
  );
}

export interface CreateAdminUserInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  adminRoleId?: string | null;
}

export interface UpdateAdminUserInput extends AuthorProfileInput {
  firstName?: string;
  lastName?: string;
  adminRoleId?: string | null;
  status?: 'active' | 'inactive';
}

/** Feature 171 (US6) — the public author profile; `null` clears a field. */
export interface AuthorProfileInput {
  avatarAssetId?: string | null | undefined;
  bio?: Record<string, string> | null | undefined;
}

/**
 * What an administrator may change about their own account. A new `password`
 * is only ever accepted together with `currentPassword`; the type keeps
 * `currentPassword` optional so that a caller which forgot it reaches the
 * refusal in {@link AdminUserService.updateSelf} instead of compiling its way
 * past it.
 */
export interface UpdateOwnAdminUserInput extends AuthorProfileInput {
  firstName?: string;
  lastName?: string;
  password?: string;
  currentPassword?: string | undefined;
}

/** Where a self-service edit came from — what `updateSelf` needs besides the edit. */
export interface UpdateOwnAdminUserContext {
  /**
   * The raw admin session cookie the request carried. A password change
   * revokes every session the account holds except the one this resolves to.
   * Absent, or not resolving to a session of this administrator, means there
   * is no session to spare and all of them go.
   */
  sessionCookieValue?: string | undefined;
  /**
   * The administrator authentication throttle the current-password check runs
   * inside. Required: the current password is a credential check like the one
   * at sign-in, and without the throttle a signed-in session could try
   * passwords without a limit.
   */
  throttle: Pick<AdminAuthenticationThrottlePort, 'verify'>;
  /** Where the request came from, for that throttle. */
  origin: AdminAuthenticationOrigin;
}

/** The refusal a self-service password change earns without the right current password. */
function currentPasswordInvalidRefusal(): HttpError {
  // 403 and not the 401 the buyer-side route answers with: the session is
  // valid, and the Admin UI treats every 401 as an expired session and signs
  // the administrator out — which a mistyped password must not do.
  return new HttpError(
    403,
    ERROR_CODES.CURRENT_PASSWORD_INVALID,
    'The current password is incorrect.',
  );
}

/**
 * The refusal a self-service password change earns when the new password is
 * the one the account already has.
 *
 * Such a request would be answered "changed" and would sign every other
 * session out while leaving the credential exactly as it was — the opposite of
 * what somebody changing a password they no longer trust is asking for. Only
 * raised once the current password has been verified, so it says nothing to a
 * caller who does not already know it.
 */
function newPasswordUnchangedRefusal(): HttpError {
  return new HttpError(
    400,
    ERROR_CODES.NEW_PASSWORD_UNCHANGED,
    'The new password is the same as the current one. Choose a different password.',
  );
}

export interface ListAdminUsersOptions {
  /** Case-insensitive substring on first name, last name, and email. Trimmed. */
  q?: string;
  /** Zero-indexed page (matches the catalog admin convention). */
  page?: number;
  /** Page size. Default 50, max 200. */
  pageSize?: number;
}

export interface ListAdminUsersResult {
  items: AdminUser[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * The refusal a write earns when it would leave an account without a role.
 *
 * An administrator's permissions and tenant reach are both read off the role,
 * so an account without one cannot act at all — and the platform refuses such
 * an account at sign-in time rather than guessing what it may reach. Refusing
 * the write is what keeps an operator from creating that state by accident.
 */
export function adminUserRoleRequiredRefusal(): HttpError {
  return new HttpError(
    400,
    ERROR_CODES.ADMIN_USER_ROLE_REQUIRED,
    'An administrator account must hold a role. Choose the role this account is given.',
  );
}

/**
 * What an operator is told at boot about accounts that have no role, or `null`
 * when there are none.
 *
 * Such accounts predate the rule above. They are deliberately **not** given a
 * role automatically — any default would hand out access nobody decided on —
 * so the state is made visible instead, with both ways to repair it. The CLI
 * one matters when the only administrator is affected: nobody can then sign in
 * to use the Admin UI.
 */
export function describeAdministratorsWithoutRole(count: number): string | null {
  if (count <= 0) return null;
  return (
    `${count} administrator account(s) hold no role and are refused until given one. ` +
    'Assign a role on the Users screen of the Admin UI, or from the command line with ' +
    '`admin_users create --email=<their e-mail> --password-stdin --first-name=<f> ' +
    '--last-name=<l> [--role=<code>]` (the instance script `admin:create`), which updates ' +
    'the existing account, sets the password given and assigns `platform_admin` unless ' +
    '`--role` names another role.'
  );
}

/**
 * What an account's create and update history entries record: the role it
 * holds — so the history shows which role was handed out — beside its status,
 * e-mail and author profile. An administrator account is a platform-global
 * record (`specs/conventions/audit-state.md` §5).
 */
export function adminUserHistoryState(
  user: Pick<AdminUser, 'email' | 'status' | 'adminRoleId' | 'avatarAssetId' | 'bio'>,
): Record<string, unknown> {
  return {
    email: user.email,
    status: user.status,
    adminRoleId: user.adminRoleId ?? null,
    avatarAssetId: user.avatarAssetId ?? null,
    bio: user.bio ?? null,
  };
}

/** The actor a run without a bus hands its Command; nothing is recorded on that path. */
const NO_BUS_ACTOR: CommandActor = {
  actorAdminUserId: null,
  impersonatedCustomerAccountId: null,
  kind: 'system',
};

export class AdminUserService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * `admin_roles`' published role surface (feature 075, Phase C). The role
     * a user is assigned to belongs to that module, so "does this role exist?"
     * is its question and not a second `em.findOne` against its table.
     */
    private readonly adminRoles: AdminRolePort,
    /**
     * `auth`'s session surface (feature 075, Phase C). A password write has to
     * be able to withdraw the sessions the old password minted, and those rows
     * belong to `auth`.
     */
    private readonly sessions: AuthSessionPort,
    /**
     * `mfa`'s login port, resolved lazily and absent while `mfa` is — the same
     * accessor `AdminAuthService` signs in through. A login begun with a
     * password leaves a pending challenge or setup ticket there, and those are
     * withdrawn with the password they were issued under.
     */
    private readonly getMfaLoginPort?: () => MfaLoginPort | undefined,
    /**
     * Feature 171 (US6) — whether a live library asset has this id. Absent in a
     * composition without the library, where an avatar cannot be set.
     */
    private readonly assetExists?: (assetId: string) => Promise<boolean>,
    /**
     * Issue #349 — `mfa`'s answer to a role's two-factor requirement starting
     * to bind somebody, resolved lazily and absent while `mfa` is. Absent, no
     * session is ended: sign-in asks for no second factor then (D-96), and the
     * requirement cannot be turned on.
     */
    private readonly getMfaAdminEnforcementPort?: () => MfaAdminEnforcementPort | undefined,
    /**
     * The Command Bus every write to an account runs through — its create,
     * update, password writes and deletion — so each is recorded by the bus,
     * on the account's own transaction (Constitution XIII). Absent only in a
     * unit test that composes nothing, where the Command runs on the
     * factory's EntityManager and records no history entry.
     */
    private readonly commandBus?: Pick<CommandBus, 'run'>,
  ) {}

  async #run<T>(command: Command<T>): Promise<T> {
    if (this.commandBus) return this.commandBus.run(command);
    return AdminUserService.#runWithoutBus(command, this.emFactory());
  }

  /** The no-bus path: the Command and its children on one EntityManager, recording nothing. */
  static async #runWithoutBus<T>(command: Command<T>, em: EntityManager): Promise<T> {
    const context: CommandContext = {
      em,
      actor: NO_BUS_ACTOR,
      run: (child) => AdminUserService.#runWithoutBus(child, em),
    };
    return (await command.run(context)).result;
  }

  /**
   * `admin_user.change_password` — the one password write, whoever makes it.
   * The entry records the account's e-mail and the route taken (`via`), never
   * the password or its hash. `prepare` runs on the Command's transaction
   * before the hash is set: the reach check of a peer reset, the rest of the
   * restore. Not reversible, as the write it replaced was not.
   */
  #passwordChange(
    id: string,
    passwordHash: string,
    via: 'self_service' | 'peer_reset' | 'cli',
    load: (em: EntityManager) => Promise<AdminUser>,
    prepare: (user: AdminUser) => Promise<void> | void = () => undefined,
  ): Command<AdminUser> {
    return {
      action: 'admin_user.change_password',
      objectType: 'admin_user',
      objectId: id,
      run: async ({ em }) => {
        const user = await load(em);
        await prepare(user);
        user.passwordHash = passwordHash;
        await em.flush();
        return { result: user, before: null, after: { email: user.email, via } };
      },
    };
  }

  /**
   * The ids of the live administrators holding a role — the people a role's
   * two-factor requirement binds. A deleted account holds no session.
   */
  async listLiveIdsByRoleId(adminRoleId: string): Promise<string[]> {
    const admins = await this.emFactory().find(AdminUser, { adminRoleId, deletedAt: null });
    return admins.map((admin) => admin.id);
  }

  /**
   * Issue #349 — end the sessions a role's holders opened without a second
   * factor, once the role has started requiring one. Called **after** the role
   * write is persisted, so a refused or rolled-back write signs nobody out.
   * Spares the session the change was made from when it is the acting
   * administrator's own. Answers how many administrators were signed out.
   */
  async endUnprotectedSessionsOfRole(
    role: Pick<AdminRoleRecord, 'id' | 'code'>,
    context: { actingAdminUserId: string; sessionCookieValue?: string | undefined },
  ): Promise<number> {
    const enforcement = this.getMfaAdminEnforcementPort?.();
    if (!enforcement) return 0;
    const holders = await this.listLiveIdsByRoleId(role.id);
    if (holders.length === 0) return 0;
    const exceptSessionId = await this.#ownSessionId(context.actingAdminUserId, context.sessionCookieValue);
    return enforcement.endUnprotectedAdminSessions(holders, {
      trigger: 'role_requirement_enabled',
      roleCode: role.code,
      ...(exceptSessionId === undefined ? {} : { exceptSessionId }),
    });
  }

  /**
   * How many of a role's holders have no enrolled second factor — the number
   * {@link endUnprotectedSessionsOfRole} would sign out — or `null` while `mfa`
   * is absent, when nothing would be.
   */
  async countUnprotectedHoldersOfRole(adminRoleId: string | null): Promise<number | null> {
    const enforcement = this.getMfaAdminEnforcementPort?.();
    if (!enforcement) return null;
    // A role that does not exist yet has no holders.
    if (adminRoleId === null) return 0;
    return enforcement.countUnprotected(await this.listLiveIdsByRoleId(adminRoleId));
  }

  /** Whether a role may start requiring a second factor here: `null` when it may, else why not. */
  async roleTwoFactorUnavailableReason(): Promise<'mfa_off' | 'encryption_key_missing' | null> {
    const enforcement = this.getMfaAdminEnforcementPort?.();
    if (!enforcement) return 'mfa_off';
    return (await enforcement.canEnforceAdminSecondFactor()) ? null : 'encryption_key_missing';
  }

  /**
   * Feature 171 (US6) — the author profile fields of a write, onto the row. An avatar
   * must name a live library asset; with no library present one cannot be set.
   */
  async #applyAuthorProfile(user: AdminUser, input: AuthorProfileInput): Promise<boolean> {
    let changed = false;
    if (input.avatarAssetId !== undefined) {
      if (input.avatarAssetId !== null && !(await this.assetExists?.(input.avatarAssetId))) {
        throw new HttpError(
          422,
          ERROR_CODES.ADMIN_USER_AVATAR_NOT_FOUND,
          'The avatar is not an asset in the library.',
          [{ path: 'avatarAssetId', issue: 'no such asset' }],
        );
      }
      user.avatarAssetId = input.avatarAssetId;
      changed = true;
    }
    if (input.bio !== undefined) {
      const bio = input.bio === null ? null : Object.fromEntries(Object.entries(input.bio).filter(([, text]) => text.trim() !== ''));
      user.bio = bio !== null && Object.keys(bio).length > 0 ? bio : null;
      changed = true;
    }
    return changed;
  }

  /**
   * Withdraw what the account's credential had already been exchanged for:
   * its sessions (all, or all but `keepSessionId`) and its pending second-step
   * logins.
   *
   * **Called after the flush, never before.** Once the new state is committed
   * nothing new can be obtained with the old credential — sign-in reads the
   * row — so everything obtained earlier exists by now and is withdrawn here.
   * Revoking first left a window: a sign-in with the old password between the
   * revocation and the flush kept a session nothing would ever revoke. What
   * the ordering leaves is a sign-in that verified the old password *before*
   * the flush and mints its session *after* this call, a window of one request.
   *
   * No `catch`: a write that reported success while the old sessions kept
   * answering would be reporting something false. A refusal here surfaces as
   * the request's error, with the new password already in force.
   */
  async #withdrawCredentials(adminUserId: string, keepSessionId?: string): Promise<void> {
    await this.sessions.destroyAllForAdmin(
      adminUserId,
      keepSessionId === undefined ? undefined : { exceptSessionId: keepSessionId },
    );
    await this.getMfaLoginPort?.()?.invalidatePending({
      subjectType: 'admin',
      subjectId: adminUserId,
    });
  }

  /**
   * List non-deleted admin users with optional substring search and offset
   * pagination. When `q` is provided, results are ordered by a relevance
   * CASE: first-name prefix > first-name contains > last-name prefix >
   * last-name contains > email prefix > email contains, then by email.
   * When `q` is empty, results are ordered by email ASC (legacy default).
   *
   * Note: search is case-insensitive but NOT diacritic-insensitive on the
   * server side — Postgres `unaccent` is not enabled in this codebase. The
   * admin Combobox handles diacritic folding client-side when `manualFilter`
   * is off; the server falls back to plain `LOWER(...) LIKE`. If a future
   * picker (customers, products) needs diacritic-insensitive server search,
   * add `unaccent` via a migration.
   */
  async list(options: ListAdminUsersOptions = {}): Promise<ListAdminUsersResult> {
    const em = this.emFactory();
    const page = Math.max(0, options.page ?? 0);
    const pageSize = Math.min(Math.max(1, options.pageSize ?? 50), 200);
    const trimmedQ = options.q?.trim() ?? '';

    if (trimmedQ === '') {
      const [items, total] = await em.findAndCount(
        AdminUser,
        { deletedAt: null },
        { orderBy: { email: 'asc', id: 'asc' }, offset: page * pageSize, limit: pageSize },
      );
      return { items, page, pageSize, total };
    }

    const needle = trimmedQ.toLowerCase();
    const prefix = `${escapeLikePattern(needle)}%`;
    const contains = `%${escapeLikePattern(needle)}%`;
    // `em.execute`, so both reads run on the EntityManager's transaction
    // context when it has one; every value is a `?` placeholder the ORM escapes.
    const where = `where "deleted_at" is null
         and (LOWER("first_name") LIKE ? or LOWER("last_name") LIKE ? or LOWER("email") LIKE ?)`;
    const whereParams = [contains, contains, contains];

    const totalRows = await em.execute<Array<{ count: string | number }>>(
      `select count(*) as "count" from "admin_users" ${where}`,
      whereParams,
    );
    const total = Number(totalRows[0]?.count ?? 0);

    const idRows = await em.execute<Array<{ id: string }>>(
      `select "id" from "admin_users" ${where}
        order by CASE
           WHEN LOWER("first_name") LIKE ? THEN 1
           WHEN LOWER("first_name") LIKE ? THEN 2
           WHEN LOWER("last_name")  LIKE ? THEN 3
           WHEN LOWER("last_name")  LIKE ? THEN 4
           WHEN LOWER("email")      LIKE ? THEN 5
           WHEN LOWER("email")      LIKE ? THEN 6
           ELSE 7
         END ASC, "email" ASC, "id" ASC
        limit ? offset ?`,
      [...whereParams, prefix, contains, prefix, contains, prefix, contains, pageSize, page * pageSize],
    );

    const ids = idRows.map((r) => r.id);
    if (ids.length === 0) return { items: [], page, pageSize, total };
    const found = await em.find(AdminUser, { id: { $in: ids } });
    // Preserve the SQL ordering — `find` with `$in` returns arbitrary order.
    const byId = new Map(found.map((u) => [u.id, u]));
    const items = ids.map((id) => byId.get(id)).filter((u): u is AdminUser => Boolean(u));
    return { items, page, pageSize, total };
  }

  async getById(id: string): Promise<AdminUser> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    const row = await em.findOne(AdminUser, { id, deletedAt: null });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    return row;
  }

  /**
   * Batch lookup for display enrichment (e.g. the audit-log actor column):
   * returns the found admin users for the given ids, tolerating unknown or
   * soft-deleted ids (they are simply omitted). Order is not guaranteed.
   */
  async listByIds(ids: string[]): Promise<AdminUser[]> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return [];
    const em = this.emFactory();
    return em.find(AdminUser, { id: { $in: unique } });
  }

  /**
   * `admin_user.create`. The entry's `after` names the role the account is
   * created with. Not reversible, as the write it replaced was not.
   */
  async create(input: CreateAdminUserInput, actor: AdminActorAuthority): Promise<AdminUser> {
    if (!input.adminRoleId) throw adminUserRoleRequiredRefusal();
    const adminRoleId = input.adminRoleId;
    await this.#assertRoleAssignable(adminRoleId, actor);
    const passwordHash = await hashPassword(input.password);
    // The entry names the account by id, so it is given one before the Command runs.
    const id = randomUUID();
    return this.#run<AdminUser>({
      action: 'admin_user.create',
      objectType: 'admin_user',
      objectId: id,
      run: async ({ em }) => {
        const user = em.create(AdminUser, {
          id,
          email: normalizeEmailAddress(input.email),
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          adminRoleId,
          status: 'active',
        });
        try {
          await em.persist(user).flush();
        } catch (err) {
          if (err instanceof UniqueConstraintViolationException) {
            throw new HttpError(
              409,
              ERROR_CODES.EMAIL_ALREADY_REGISTERED,
              'An admin user with that email already exists.',
            );
          }
          throw err;
        }
        return { result: user, before: null, after: adminUserHistoryState(user) };
      },
    });
  }

  async update(
    id: string,
    input: UpdateAdminUserInput,
    actor: AdminActorAuthority,
    context: { sessionCookieValue?: string | undefined; actingAdminUserId?: string } = {},
  ): Promise<AdminUser> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    // Set inside the Command, read after it commits.
    const assigned: { role: AdminRoleRecord | null } = { role: null };
    // `admin_user.update`: the entry's `before` and `after` name the role the
    // account held and holds. Not reversible, as the write it replaced was not.
    const user = await this.#run<AdminUser>({
      action: 'admin_user.update',
      objectType: 'admin_user',
      objectId: id,
      run: async ({ em }) => {
        const user = await this.#getByIdOn(em, id);
        await this.#assertWithinReach(user, actor);
        const before = adminUserHistoryState(user);
        if (input.adminRoleId !== undefined) {
          // `null` used to clear the role. An account always holds one now, so the
          // only role change is one role for another.
          if (input.adminRoleId === null) throw adminUserRoleRequiredRefusal();
          const role = await this.#assertRoleAssignable(input.adminRoleId, actor);
          if (role.id !== user.adminRoleId) assigned.role = role;
          user.adminRoleId = input.adminRoleId;
        }
        if (input.firstName !== undefined) user.firstName = input.firstName;
        if (input.lastName !== undefined) user.lastName = input.lastName;
        if (input.status !== undefined) user.status = input.status;
        await this.#applyAuthorProfile(user, input);
        await em.flush();
        return { result: user, before, after: adminUserHistoryState(user) };
      },
    });
    // A deactivated account must not keep answering on the sessions it already
    // holds, nor finish a login it had begun.
    if (input.status === 'inactive') await this.#withdrawCredentials(user.id);
    // Issue #349 — given a role that requires a second factor, an account with
    // none keeps no session it opened without one. After the flush, for the
    // reason `#withdrawCredentials` gives.
    else if (assigned.role?.requiresTwoFactor) {
      const assignedRole = assigned.role;
      const enforcement = this.getMfaAdminEnforcementPort?.();
      if (enforcement) {
        const exceptSessionId =
          context.actingAdminUserId === user.id
            ? await this.#ownSessionId(user.id, context.sessionCookieValue)
            : undefined;
        await enforcement.endUnprotectedAdminSessions([user.id], {
          trigger: 'role_assigned',
          roleCode: assignedRole.code,
          ...(exceptSessionId === undefined ? {} : { exceptSessionId }),
        });
      }
    }
    return user;
  }

  /**
   * An administrator edits their own account — `PATCH /api/v1/admin/me`.
   *
   * A new password is a credential change, so it is accepted only with the
   * current one, verified with `verifyPassword` — the same constant-time
   * argon2 verification sign-in uses. A session is not that proof: whoever
   * holds an unattended browser or a copied cookie holds a session, and
   * without this check could replace the password and keep the account.
   *
   * A new password equal to the current one is refused too
   * (`NEW_PASSWORD_UNCHANGED`): it would report a change, and sign the other
   * sessions out, without changing the credential.
   *
   * A refused attempt is **not** written to the audit log. That follows what
   * the module does for a failed sign-in, which is refused without a row; the
   * audit log records writes that happened.
   *
   * The verification runs **before anything is assigned**, and the new hash is
   * computed before the first assignment too, so the request takes effect
   * whole or not at all: a refused password change does not leave the name
   * half of the same request applied.
   *
   * A password change also **revokes every other session the account holds**
   * — the sign-ins on other browsers and the impersonations it started —
   * through the same `destroyAllForAdmin` a peer reset uses. Somebody changing
   * their password because another party may hold a session needs that
   * session gone, not merely unable to sign in again. The one session kept is
   * the caller's own, so the change does not throw them out of the screen they
   * made it on; it is taken from the request's cookie and counted only when it
   * resolves to an admin session of this very account.
   *
   * The revocation runs **after** the flush, as in `resetPassword` and for the
   * reason `#withdrawCredentials` gives. The two writes are not one
   * transaction — the sessions are `auth`'s rows and its Redis cache. Which
   * session is the caller's is worked out before anything is written.
   *
   * The audit trail tells the two halves apart. A password change is an
   * `admin_user.change_password` entry marked `via: 'self_service'` (a peer
   * reset is `via: 'peer_reset'`), and it carries neither password nor hash; a
   * name change is the `admin_user.update` entry it always was. Each is a
   * Command (issue #2474). A request that does both records both: the update
   * runs the password change as its child, so the two entries and the write
   * commit in one transaction.
   */
  async updateSelf(
    id: string,
    input: UpdateOwnAdminUserInput,
    context: UpdateOwnAdminUserContext,
  ): Promise<AdminUser> {
    const user = await this.#getByIdOn(this.emFactory(), id);
    let passwordHash: string | undefined;
    if (input.password !== undefined) {
      const currentPassword = input.currentPassword;
      // Nothing was presented, so there is no attempt to count.
      if (currentPassword === undefined) throw currentPasswordInvalidRefusal();
      // Counted under the account's e-mail address, the key sign-in uses: one
      // budget for the password wherever it is asked for. While a delay runs
      // this rejects with 429 before the password is looked at, and — like any
      // refusal here — before anything below is assigned.
      const matches = await context.throttle.verify(
        { factor: 'password', account: user.email, ...context.origin },
        async () => ({
          ok: await verifyPassword(user.passwordHash, currentPassword),
          adminUserId: user.id,
        }),
      );
      if (!matches) throw currentPasswordInvalidRefusal();
      // `currentPassword` has just been verified, so comparing the two strings
      // is comparing the new password with the stored one.
      if (input.password === currentPassword) throw newPasswordUnchangedRefusal();
      passwordHash = await hashPassword(input.password);
    }
    const editsProfile =
      input.firstName !== undefined ||
      input.lastName !== undefined ||
      input.avatarAssetId !== undefined ||
      input.bio !== undefined;
    const keep =
      passwordHash === undefined
        ? undefined
        : await this.#ownSessionId(user.id, context.sessionCookieValue);
    const load = (em: EntityManager) => this.#getByIdOn(em, id);
    const passwordChange =
      passwordHash === undefined ? null : this.#passwordChange(id, passwordHash, 'self_service', load);
    const updated =
      passwordChange !== null && !editsProfile
        ? await this.#run(passwordChange)
        : await this.#run<AdminUser>({
            action: 'admin_user.update',
            objectType: 'admin_user',
            objectId: id,
            run: async (ctx) => {
              if (passwordChange !== null) {
                // A child Command: its own entry, on this transaction. The bus
                // always provides `run`; a context without it is refused rather
                // than leaving the password unchanged.
                if (!ctx.run) throw new Error('admin_user.update: a password change needs the Command Bus to run it.');
                await ctx.run(passwordChange);
              }
              const row = await load(ctx.em);
              const before = adminUserHistoryState(row);
              if (input.firstName !== undefined) row.firstName = input.firstName;
              if (input.lastName !== undefined) row.lastName = input.lastName;
              await this.#applyAuthorProfile(row, input);
              await ctx.em.flush();
              return { result: row, before, after: adminUserHistoryState(row) };
            },
          });
    if (passwordHash !== undefined) await this.#withdrawCredentials(updated.id, keep);
    return updated;
  }

  /**
   * The id of the session `cookieValue` resolves to, when it is an admin
   * session of `adminUserId` — otherwise nothing. `loadSession` checks the
   * token, so a cookie that merely names another session's id spares nothing.
   */
  async #ownSessionId(
    adminUserId: string,
    cookieValue: string | undefined,
  ): Promise<string | undefined> {
    if (!cookieValue) return undefined;
    const resolved = await this.sessions.loadSession(cookieValue);
    if (resolved?.kind !== 'admin' || resolved.session.adminUserId !== adminUserId) {
      return undefined;
    }
    return resolved.session.id;
  }

  /**
   * Set an admin user's password on someone else's authority — issue #252.
   *
   * This is the module's password-write seam, and it is written to be the only
   * one: the e-mail-keyed self-service reset that follows the packaging
   * programme differs in **who is authorised** (a token instead of a peer's
   * `admin_users:manage`), not in what the write does. It calls this.
   *
   * Two things happen, in this order:
   *
   *  1. the new hash is persisted by the `admin_user.change_password`
   *     Command, whose audit entry records the target and the route taken —
   *     never the password and never its hash, and
   *  2. every session the target holds is revoked — including, when an
   *     operator resets their own password here, the one making the request —
   *     and so is every login the target had begun and not finished.
   *
   * The order is `#withdrawCredentials`'s to explain: revoking first let a
   * sign-in with the old password, between the two steps, keep a session.
   */
  async resetPassword(
    id: string,
    newPassword: string,
    actor: AdminActorAuthority,
  ): Promise<AdminUser> {
    // Refused before the hash is computed, and again on the Command's
    // transaction, where the write is decided.
    await this.#assertWithinReach(await this.#getByIdOn(this.emFactory(), id), actor);
    const passwordHash = await hashPassword(newPassword);
    const user = await this.#run(
      this.#passwordChange(
        id,
        passwordHash,
        'peer_reset',
        (em) => this.#getByIdOn(em, id),
        (row) => this.#assertWithinReach(row, actor),
      ),
    );
    await this.#withdrawCredentials(user.id);
    return user;
  }

  /**
   * The bootstrap command (`admin_users create`) run again for an account that
   * already exists: it sets the password, the name and the role, and puts the
   * account back in service — a deactivated or deleted one included.
   *
   * That is a credential change made on somebody else's authority, so it does
   * what `resetPassword` does: the write runs as the
   * `admin_user.change_password` Command, marked `via: 'cli'`, and once it is
   * committed every session the account holds and every login it had begun is
   * withdrawn. The entry has no acting administrator: the host's CLI
   * dispatcher runs every module command inside a system scope, outside any
   * request, so the bus records the system actor — as it does for
   * `orders transition-effects-repair --apply` (issue #2474).
   */
  async restoreFromCli(
    id: string,
    input: { password: string; firstName: string; lastName: string; adminRoleId: string },
  ): Promise<AdminUser> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    const passwordHash = await hashPassword(input.password);
    const user = await this.#run(
      this.#passwordChange(
        id,
        passwordHash,
        'cli',
        // A deactivated or deleted account included: putting it back is the point.
        async (em) => {
          const row = await em.findOne(AdminUser, { id });
          if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
          return row;
        },
        (row) => {
          row.firstName = input.firstName;
          row.lastName = input.lastName;
          row.adminRoleId = input.adminRoleId;
          row.status = 'active';
          row.deletedAt = null;
        },
      ),
    );
    await this.#withdrawCredentials(user.id);
    return user;
  }

  /** Live accounts that hold no role — the state the boot notice reports. */
  async countWithoutRole(): Promise<number> {
    return this.emFactory().count(AdminUser, { adminRoleId: null, deletedAt: null });
  }

  /**
   * `admin_user.delete` (issue #2474): the entry's `before` names the account
   * by its e-mail. Not reversible, as the write it replaced was not.
   */
  async softDelete(id: string, actor: AdminActorAuthority): Promise<void> {
    const user = await this.#run<AdminUser>({
      action: 'admin_user.delete',
      objectType: 'admin_user',
      objectId: id,
      run: async ({ em }) => {
        const row = await this.#getByIdOn(em, id);
        await this.#assertWithinReach(row, actor);
        row.deletedAt = new Date();
        row.status = 'inactive';
        await em.flush();
        return { result: row, before: { email: row.email }, after: null };
      },
    });
    // A deleted account's sessions, and any login it had begun, go with it.
    await this.#withdrawCredentials(user.id);
  }

  /**
   * Set (or revert) an admin user's preferred Admin UI language —
   * feature 019 / FR-002, FR-004, FR-006. Validation against the
   * supported allowlist lives at the route boundary so this method
   * trusts its input. Passing `null` reverts to the platform default
   * ("no preference saved" → resolver treats as English).
   */
  async setPreferredLanguage(
    id: string,
    preferredLanguage: string | null,
  ): Promise<AdminUser> {
    // command-coverage-ignore: per-admin Admin-UI language preference — personal
    // UI setting, not an audited domain-state mutation.
    const em = this.emFactory();
    const user = await this.#getByIdOn(em, id);
    user.preferredLanguage = preferredLanguage;
    await em.flush();
    return user;
  }

  async #getByIdOn(em: EntityManager, id: string): Promise<AdminUser> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    const row = await em.findOne(AdminUser, { id, deletedAt: null });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Admin user not found.');
    return row;
  }

  /**
   * The role exists and the actor holds every permission it grants.
   *
   * `getById` raises the same 404 `Admin role not found.` this method used to
   * raise itself, so no `catch` is wanted and none is written: an absent
   * `admin_roles` must refuse the assignment, not let it through unvalidated.
   */
  async #assertRoleAssignable(id: string, actor: AdminActorAuthority): Promise<AdminRoleRecord> {
    const role = await this.adminRoles.getById(id);
    const missing = permissionsNotHeld(role.permissions, actor.permissions);
    if (missing.length > 0) throw roleGrantExceededRefusal(missing);
    return role;
  }

  /**
   * The account's current role holds nothing the actor lacks. Runs before
   * anything is assigned, so a refused write leaves the account as it was. An
   * account with no role — one that predates the rule that every account holds
   * one — is within everybody's reach, because assigning it a role is how it is
   * repaired.
   */
  async #assertWithinReach(user: AdminUser, actor: AdminActorAuthority): Promise<void> {
    if (!user.adminRoleId || actor.permissions.includes(ADMIN_PERMISSION_WILDCARD)) return;
    const role = await this.adminRoles.getById(user.adminRoleId);
    const missing = permissionsNotHeld(role.permissions, actor.permissions);
    if (missing.length > 0) throw adminUserOutranksActorRefusal(missing);
  }
}
