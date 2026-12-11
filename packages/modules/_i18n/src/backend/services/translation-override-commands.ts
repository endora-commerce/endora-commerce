import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  validateOverride,
  type DeleteTranslationOverrideBodySchema,
  type PutTranslationOverrideBody,
  type ReviewTranslationOverrideBodySchema,
  type TranslationFinding,
  type TranslationOverrideIdentity,
  type TranslationOverrideStatus,
  type TranslationRow,
  type TranslationShape,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { i18nErrorCodes } from '../../manifest.js';
import { baseHashOf, type OverrideStatusRunResult, type OverrideStatusScope } from './override-status.js';
import { isOverrideApplied } from './translation-resolver.js';
import type { CatalogueKey, TranslationCatalogue } from './translation-catalogue.js';
import type { TranslationChange } from './translation-snapshot.js';

/**
 * Spec 206 WP-3 (FR-023, FR-030–FR-037, FR-044, FR-051) — the five override
 * Commands, each through `CommandBus.run`, so every write is audited alike:
 *
 *   i18n.translation_override.set       create or update, at a scope
 *   i18n.translation_override.reverted  delete an instance override
 *   i18n.translation_override.reset     delete a channel override (Reset to inherited)
 *   i18n.translation_override.reviewed  base_changed → current, the base re-recorded
 *   i18n.translation_override.deleted   delete an orphaned override
 *
 * The audit state is the whole row, forms included, with `changedFields`
 * (`audit-state.md` § 5: a platform-global record of instance configuration).
 * The override revision is bumped inside the Command's transaction, so it
 * commits with the row; the change is announced to every process after the
 * commit. An instance write re-derives the channel overrides beneath it.
 */

/** The audit `objectType` of every override Command. */
export const TRANSLATION_OVERRIDE_OBJECT_TYPE = 'translation_override';

export const TRANSLATION_OVERRIDE_ACTIONS = {
  set: 'i18n.translation_override.set',
  reverted: 'i18n.translation_override.reverted',
  reset: 'i18n.translation_override.reset',
  reviewed: 'i18n.translation_override.reviewed',
  deleted: 'i18n.translation_override.deleted',
} as const;

type DeleteBody = ReturnType<typeof DeleteTranslationOverrideBodySchema.parse>;
type ReviewBody = ReturnType<typeof ReviewTranslationOverrideBodySchema.parse>;
type Forms = Readonly<Record<string, string>>;

export interface TranslationOverrideCommandsDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly em: () => EntityManager;
  /** The catalogue of a surface: module bundles, or the storefront's (spec 206 WP-7). */
  readonly catalogueFor: (surface: TranslationSurface) => TranslationCatalogue;
  readonly isLanguageEnabled: (language: string) => boolean;
  /** Whether a sales channel exists and is active. */
  readonly isChannelActive: (salesChannelId: string) => Promise<boolean>;
  /** After commit: drop this process's entry and tell the others. */
  readonly publishChange: (change: TranslationChange) => Promise<void>;
  /** Re-derive statuses after an instance write (the channel rows beneath it). */
  readonly deriveStatuses: (scope: OverrideStatusScope) => Promise<OverrideStatusRunResult>;
  /**
   * After a storefront change committed: post the storefront's cache tags
   * (spec 206 WP-7, FR-052). Best effort; never fails the write.
   */
  readonly revalidateStorefront?: (change: { language: string; salesChannelId: string | null }) => Promise<void>;
  /**
   * Work after the commit failed — the announcement or the re-derivation. The
   * write stands and answers success; this logs what was not done.
   */
  readonly onAfterCommitFailed?: (error: unknown, identity: TranslationOverrideIdentity) => void;
}

interface OverrideRecord {
  id: string;
  surface: string;
  namespace: string;
  key: string;
  language: string;
  sales_channel_id: string | null;
  shape: TranslationShape;
  forms: Record<string, string>;
  base_hash: string;
  base_forms_at_save: Record<string, string> | null;
  status: TranslationOverrideStatus;
  revision: number;
}

/** The fields the audit state carries, and the ones `changedFields` compares. */
const COMPARED = ['shape', 'forms', 'baseHash', 'baseFormsAtSave', 'status', 'revision'] as const;

export class TranslationOverrideCommands {
  constructor(private readonly deps: TranslationOverrideCommandsDeps) {}

  /** `PUT …/translations/override` — the row as the editor shows it, and the validator's warnings. */
  async set(
    body: PutTranslationOverrideBody,
    actorId: string | null,
  ): Promise<{ row: TranslationRow; warnings: TranslationFinding[] }> {
    if (!this.deps.isLanguageEnabled(body.language)) {
      throw new HttpError(
        422,
        i18nErrorCodes.TRANSLATION_LANGUAGE_DISABLED,
        `Language "${body.language}" is not an enabled translation language.`,
      );
    }
    await this.requireChannel(body.salesChannelId);
    const key = await this.requireKey(body);

    const reference = await this.deps.catalogueFor(body.surface).referenceFor(key, body.language);
    const findings = validateOverride({ language: body.language, shape: key.shape, forms: body.forms, reference });
    if (findings.errors.length > 0) {
      throw new HttpError(422, i18nErrorCodes.TRANSLATION_OVERRIDE_INVALID, 'The override does not pass validation.', {
        findings: [...findings.errors, ...findings.warnings],
      });
    }

    const existing = await this.find(this.deps.em(), body);
    const objectId = existing?.id ?? randomUUID();
    let revision = 0;
    await this.deps.commandBus.run<void>({
      action: TRANSLATION_OVERRIDE_ACTIONS.set,
      objectType: TRANSLATION_OVERRIDE_OBJECT_TYPE,
      objectId,
      run: async ({ em }) => {
        const tx = em as EntityManager;
        const current = await this.find(tx, body, true);
        if ((current?.id ?? null) !== (existing?.id ?? null) || current?.revision !== body.revision) {
          throw conflict();
        }
        const base = await this.inheritedForms(tx, key, body);
        const forms = { ...body.forms } as Record<string, string>;
        let after: OverrideRecord;
        if (current === undefined) {
          const inserted = (await tx.execute(
            `insert into "translation_overrides" ("id", "surface", "namespace", "key", "language", "sales_channel_id", ` +
              `"shape", "forms", "base_hash", "base_forms_at_save", "status", "revision", "created_at", "updated_at", "updated_by") ` +
              `values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, 'current', 1, now(), now(), ?) ` +
              `on conflict do nothing returning ${COLUMNS}`,
            [
              objectId,
              body.surface,
              body.namespace,
              body.key,
              body.language,
              body.salesChannelId,
              key.shape,
              JSON.stringify(forms),
              hashOf(key, base),
              JSON.stringify(base),
              actorId,
            ],
          )) as OverrideRecord[];
          // Another first save of the same override committed in between.
          if (inserted[0] === undefined) throw conflict();
          after = inserted[0];
        } else {
          after = await this.update(tx, current.id, {
            shape: key.shape,
            forms,
            baseHash: hashOf(key, base),
            baseFormsAtSave: base,
            actorId,
          });
        }
        revision = await bumpRevision(tx);
        return { result: undefined, before: current ? stateOf(current) : null, after: stateAfter(after, current) };
      },
    });
    await this.afterCommit(body, revision);
    const row = await this.deps.catalogueFor(body.surface).row(body.namespace, body.key, body.salesChannelId ?? 'instance');
    return { row: row!, warnings: findings.warnings };
  }

  /** `DELETE …/translations/override` — `.reverted` at the instance, `.reset` at a channel. */
  async remove(body: DeleteBody): Promise<void> {
    await this.requireKey(body);
    const action = body.salesChannelId === null ? TRANSLATION_OVERRIDE_ACTIONS.reverted : TRANSLATION_OVERRIDE_ACTIONS.reset;
    await this.deleteWith(body, action, (row) => {
      if (row.revision !== body.revision) throw conflict();
    });
  }

  /** `POST …/translations/override/review` — accept the moved base: `current`, the base re-recorded. */
  async review(body: ReviewBody, actorId: string | null): Promise<void> {
    const key = await this.requireKey(body);
    const existing = await this.requireRow(body);
    let revision = 0;
    await this.deps.commandBus.run<void>({
      action: TRANSLATION_OVERRIDE_ACTIONS.reviewed,
      objectType: TRANSLATION_OVERRIDE_OBJECT_TYPE,
      objectId: existing.id,
      run: async ({ em }) => {
        const tx = em as EntityManager;
        const current = await this.find(tx, body, true);
        if (current === undefined) throw conflict();
        if (current.id !== existing.id || current.revision !== body.revision || current.status !== 'base_changed') {
          throw conflict();
        }
        const base = await this.inheritedForms(tx, key, body);
        const after = await this.update(tx, current.id, {
          shape: current.shape,
          forms: current.forms,
          baseHash: hashOf(key, base),
          baseFormsAtSave: base,
          actorId,
        });
        revision = await bumpRevision(tx);
        return { result: undefined, before: stateOf(current), after: stateAfter(after, current) };
      },
    });
    await this.afterCommit(body, revision);
  }

  /** `DELETE …/translations/orphan` — only an `orphaned` override; its key may be gone. */
  async deleteOrphan(body: TranslationOverrideIdentity): Promise<void> {
    await this.deleteWith(body, TRANSLATION_OVERRIDE_ACTIONS.deleted, (row) => {
      if (row.status !== 'orphaned') throw conflict();
    });
  }

  // -------------------------------------------------------------------------

  private async deleteWith(
    body: TranslationOverrideIdentity,
    action: string,
    check: (row: OverrideRecord) => void,
  ): Promise<void> {
    const existing = await this.requireRow(body);
    let revision = 0;
    await this.deps.commandBus.run<void>({
      action,
      objectType: TRANSLATION_OVERRIDE_OBJECT_TYPE,
      objectId: existing.id,
      run: async ({ em }) => {
        const tx = em as EntityManager;
        const current = await this.find(tx, body, true);
        if (current === undefined) throw conflict();
        if (current.id !== existing.id) throw conflict();
        check(current);
        await tx.execute(`delete from "translation_overrides" where "id" = ?`, [current.id]);
        revision = await bumpRevision(tx);
        return { result: undefined, before: stateOf(current), after: null };
      },
    });
    await this.afterCommit(body, revision);
  }

  /**
   * After the commit: announce the change, and after an instance write
   * re-derive the channel rows beneath it. The write has committed, so a
   * failure here is logged and never turns it into an error answer.
   */
  private async afterCommit(identity: TranslationOverrideIdentity, revision: number): Promise<void> {
    const change = {
      surface: identity.surface,
      namespace: identity.namespace,
      language: identity.language,
      salesChannelId: identity.salesChannelId,
      revision,
    };
    await this.safely(identity, () => this.deps.publishChange(change));
    if (identity.surface === 'storefront') {
      await this.safely(identity, async () =>
        this.deps.revalidateStorefront?.({ language: identity.language, salesChannelId: identity.salesChannelId }),
      );
    }
    if (identity.salesChannelId !== null) return;
    // What the channel overrides of this key inherit has moved: re-derive them,
    // and drop every process's delta of a channel whose row changed status.
    await this.safely(identity, async () => {
      const result = await this.deps.deriveStatuses({
        surface: identity.surface,
        namespace: identity.namespace,
        key: identity.key,
        language: identity.language,
      });
      for (const touched of result.touched) {
        if (touched.salesChannelId === null) continue;
        await this.deps.publishChange({ ...change, namespace: touched.namespace, salesChannelId: touched.salesChannelId });
        if (identity.surface === 'storefront') {
          await this.deps.revalidateStorefront?.({ language: touched.language, salesChannelId: touched.salesChannelId });
        }
      }
    });
  }

  private async safely(identity: TranslationOverrideIdentity, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.deps.onAfterCommitFailed?.(error, identity);
    }
  }

  private async requireChannel(salesChannelId: string | null): Promise<void> {
    if (salesChannelId !== null && !(await this.deps.isChannelActive(salesChannelId))) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such active sales channel.');
    }
  }

  /** The catalogue key the identity names; a module that is off has none (404). */
  private async requireKey(identity: TranslationOverrideIdentity): Promise<CatalogueKey> {
    const key = await this.deps.catalogueFor(identity.surface).keyOf(identity.namespace, identity.key);
    if (key === null) throw notFound();
    return key;
  }

  /**
   * The stored override a DELETE or review names. One that is gone answers
   * 409, as a stale revision does on PUT: what the caller read is no longer
   * there (the ruling on #2448).
   */
  private async requireRow(identity: TranslationOverrideIdentity): Promise<OverrideRecord> {
    const row = await this.find(this.deps.em(), identity);
    if (row === undefined) throw conflict();
    return row;
  }

  private async find(
    em: EntityManager,
    identity: TranslationOverrideIdentity,
    lock = false,
  ): Promise<OverrideRecord | undefined> {
    const rows = (await em.execute(
      `select ${COLUMNS} from "translation_overrides" ` +
        `where "surface" = ? and "namespace" = ? and "key" = ? and "language" = ? ` +
        `and "sales_channel_id" is not distinct from ?${lock ? ' for update' : ''}`,
      [identity.surface, identity.namespace, identity.key, identity.language, identity.salesChannelId],
    )) as OverrideRecord[];
    return rows[0];
  }

  private async update(
    tx: EntityManager,
    id: string,
    next: { shape: TranslationShape; forms: Forms; baseHash: string; baseFormsAtSave: Forms; actorId: string | null },
  ): Promise<OverrideRecord> {
    const rows = (await tx.execute(
      `update "translation_overrides" set "shape" = ?, "forms" = ?::jsonb, "base_hash" = ?, ` +
        `"base_forms_at_save" = ?::jsonb, "status" = 'current', "revision" = "revision" + 1, ` +
        `"updated_at" = now(), "updated_by" = ? where "id" = ? returning ${COLUMNS}`,
      [next.shape, JSON.stringify(next.forms), next.baseHash, JSON.stringify(next.baseFormsAtSave), next.actorId, id],
    )) as OverrideRecord[];
    return rows[0]!;
  }

  /**
   * The text the override inherits at its scope, read in the transaction: a
   * channel override inherits the applied instance override above the shipped
   * text, an instance override the shipped text. `{ other }` for a message.
   */
  private async inheritedForms(
    tx: EntityManager,
    key: CatalogueKey,
    identity: TranslationOverrideIdentity,
  ): Promise<Forms> {
    if (identity.salesChannelId !== null) {
      const instance = await this.find(tx, { ...identity, salesChannelId: null });
      if (instance !== undefined && isOverrideApplied(instance.status) && instance.shape === key.shape) {
        return key.shape === 'plural' ? instance.forms : { other: instance.forms['other'] ?? '' };
      }
    }
    const shipped = await this.deps.catalogueFor(identity.surface).shippedFormsOf(key, identity.language);
    if (shipped === null) throw notFound();
    return shipped;
  }
}

const COLUMNS =
  `"id", "surface", "namespace", "key", "language", "sales_channel_id", "shape", "forms", ` +
  `"base_hash", "base_forms_at_save", "status", "revision"`;

/** The hash `OverrideStatusDeriver` compares: the text of a message, the forms of a group. */
function hashOf(key: CatalogueKey, forms: Forms): string {
  return baseHashOf(key.shape === 'plural' ? forms : (forms['other'] ?? ''));
}

async function bumpRevision(tx: EntityManager): Promise<number> {
  const rows = (await tx.execute(
    `update "translation_override_revision" set "value" = "value" + 1 where "id" = 1 returning "value"`,
  )) as Array<{ value: string | number }>;
  return Number(rows[0]!.value);
}

/** The audit state: the whole row, forms included. */
function stateOf(row: OverrideRecord): Record<string, unknown> {
  return {
    id: row.id,
    surface: row.surface,
    namespace: row.namespace,
    key: row.key,
    language: row.language,
    salesChannelId: row.sales_channel_id,
    shape: row.shape,
    forms: row.forms,
    baseHash: row.base_hash,
    baseFormsAtSave: row.base_forms_at_save,
    status: row.status,
    revision: row.revision,
  };
}

/** The state after a write, with the sorted names of what it changed (all of them for a new row). */
function stateAfter(row: OverrideRecord, previous: OverrideRecord | undefined): Record<string, unknown> {
  const state = stateOf(row);
  const before = previous === undefined ? null : stateOf(previous);
  state['changedFields'] = COMPARED.filter(
    (field) => before === null || JSON.stringify(before[field]) !== JSON.stringify(state[field]),
  ).sort();
  return state;
}

function conflict(): HttpError {
  return new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The override was changed since it was read.');
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such translation key or override.');
}
