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
import type { TranslationImportChange } from './translation-csv.js';

/**
 * Spec 206 WP-3 (FR-023, FR-030–FR-037, FR-044, FR-051) — the override
 * Commands, each through `CommandBus.run`, so every write is audited alike:
 *
 *   i18n.translation_override.set       create or update, at a scope
 *   i18n.translation_override.reverted  delete an instance override
 *   i18n.translation_override.reset     delete a channel override (Reset to inherited)
 *   i18n.translation_override.reviewed  base_changed → current, the base re-recorded
 *   i18n.translation_override.deleted   delete an orphaned override
 *   i18n.translation_override.imported  create or update from a CSV row (WP-9), one per
 *                                       changed override, children of one batch
 *   i18n.translation_override.renamed   move to a module's renamed key (WP-9), system
 *
 * The audit state is the whole row, forms included, with `changedFields`
 * (`audit-state.md` § 5: a platform-global record of instance configuration).
 * The override revision is bumped inside the Command's transaction, so it
 * commits with the row — once per Command, and once per import for all its
 * `.imported` children; the change is announced to every process after the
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
  imported: 'i18n.translation_override.imported',
  renamed: 'i18n.translation_override.renamed',
} as const;

/**
 * The batch an import runs its `.imported` Commands in (WP-9): one transaction,
 * so a file is written whole or not at all. It records no audit entry of its
 * own — each override's Command records one, carrying the batch's `importId`.
 */
export const TRANSLATION_IMPORT_BATCH_ACTION = 'i18n.translation_import.batch';
const TRANSLATION_IMPORT_OBJECT_TYPE = 'translation_import';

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
/** A rename also moves the key. */
const RENAME_COMPARED = [...COMPARED, 'key'] as const;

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
        const written = await this.write(em as EntityManager, key, body, body.forms, body.revision, actorId, objectId, existing?.id ?? null);
        revision = written.revision;
        return { result: undefined, before: written.before, after: written.after };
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

  /**
   * WP-9 — the changed overrides of a CSV import, in one transaction: a
   * conflict on any of them (a row another administrator saved since the file
   * was checked) answers 409 and writes none. The texts were validated by the
   * import; the revision each names is checked again here, under the row lock.
   *
   * Set-based since the review of #2456, so a large file does not hold the
   * global override revision for the length of thousands of statements:
   *
   *   1. one locked read of every override the file names, and one read of the
   *      instance overrides its channel rows inherit from;
   *   2. the inserts and the updates, a statement per {@link WRITE_CHUNK} rows;
   *   3. one `.imported` child Command per changed override, which records
   *      the state the batch wrote — the audit entry, the hooks and the outbox
   *      are each child's, as for any Command — and writes nothing itself;
   *   4. the global override revision, bumped **once** and last, so its row is
   *      locked only from there to the commit; every override of the import
   *      shares that revision.
   *
   * A channel row inherits the instance text the same file writes, wherever
   * the two rows stand in the file.
   */
  async importBatch(changes: readonly TranslationImportChange[], actorId: string | null): Promise<void> {
    if (changes.length === 0) return;
    for (const channel of new Set(changes.map((change) => change.identity.salesChannelId))) {
      await this.requireChannel(channel);
    }
    const keyed: Array<{ change: TranslationImportChange; key: CatalogueKey }> = [];
    for (const change of changes) keyed.push({ change, key: await this.requireKey(change.identity) });

    const importId = randomUUID();
    let revision = 0;
    await this.deps.commandBus.run<void>({
      action: TRANSLATION_IMPORT_BATCH_ACTION,
      objectType: TRANSLATION_IMPORT_OBJECT_TYPE,
      objectId: importId,
      run: async (ctx) => {
        if (ctx.run === undefined) throw new Error('[i18n] a translation import needs the Command Bus to run its Commands');
        const tx = ctx.em as EntityManager;

        const stored = await this.findMany(tx, keyed.map(({ change }) => change.identity), true);
        for (const { change } of keyed) {
          if (stored.get(identityId(change.identity))?.revision !== change.revision) throw conflict();
        }

        // What each override inherits: the instance text this file writes, else the stored one, else the shipped one.
        const writtenAtInstance = new Map<string, Forms>();
        for (const { change } of keyed) {
          if (change.identity.salesChannelId === null) writtenAtInstance.set(identityId(change.identity), change.forms);
        }
        const instances = await this.findMany(
          tx,
          keyed
            .filter(({ change }) => change.identity.salesChannelId !== null)
            .map(({ change }) => ({ ...change.identity, salesChannelId: null })),
          false,
        );
        const planned: PlannedWrite[] = [];
        for (const { change, key } of keyed) {
          const instanceId = identityId({ ...change.identity, salesChannelId: null });
          let base: Forms | null = null;
          if (change.identity.salesChannelId !== null) {
            const written = writtenAtInstance.get(instanceId);
            const instance = instances.get(instanceId);
            if (written !== undefined) base = key.shape === 'plural' ? written : { other: written['other'] ?? '' };
            else if (instance !== undefined && isOverrideApplied(instance.status) && instance.shape === key.shape) {
              base = key.shape === 'plural' ? instance.forms : { other: instance.forms['other'] ?? '' };
            }
          }
          base ??= await this.deps.catalogueFor(change.identity.surface).shippedFormsOf(key, change.identity.language);
          if (base === null) throw notFound();
          planned.push({ change, key, base, existing: stored.get(identityId(change.identity)) });
        }

        const written = new Map<string, OverrideRecord>();
        for (const row of await this.insertMany(tx, planned.filter((plan) => plan.existing === undefined), actorId)) {
          written.set(identityId(identityOfRecord(row)), row);
        }
        // Another first save of one of these overrides committed in between.
        if (written.size !== planned.filter((plan) => plan.existing === undefined).length) throw conflict();
        for (const row of await this.updateMany(tx, planned.filter((plan) => plan.existing !== undefined), actorId)) {
          written.set(identityId(identityOfRecord(row)), row);
        }

        for (const plan of planned) {
          const after = written.get(identityId(plan.change.identity))!;
          await ctx.run<void>({
            action: TRANSLATION_OVERRIDE_ACTIONS.imported,
            objectType: TRANSLATION_OVERRIDE_OBJECT_TYPE,
            objectId: after.id,
            run: async () => ({
              result: undefined,
              before: plan.existing ? stateOf(plan.existing) : null,
              after: { ...stateAfter(after, plan.existing), importId },
            }),
          });
        }
        revision = await bumpRevision(tx);
        // The batch itself writes nothing: each override's Command records its entry.
        return { result: undefined, skipAudit: true };
      },
    });
    await this.afterBatch(changes.map((change) => ({ identity: change.identity, revision })));
  }

  /**
   * WP-9 (FR-071) — move one override to the key its module renamed it to:
   * `.renamed`, run by the system on reconcile. Answers whether it moved: a row
   * that is gone, already moved or whose target slot is taken stays as it is,
   * and nothing is recorded for it.
   */
  async rename(move: { readonly id: string; readonly from: string; readonly to: string }): Promise<boolean> {
    return renameTranslationOverride(this.deps.commandBus, move);
  }

  // -------------------------------------------------------------------------

  /**
   * Create or update the override at `identity` inside a Command, at the
   * revision the caller opened (`undefined` for a first save): the body of
   * `.set`. An import writes its rows set-based ({@link importBatch}).
   */
  private async write(
    tx: EntityManager,
    key: CatalogueKey,
    identity: TranslationOverrideIdentity,
    submitted: Forms,
    expectedRevision: number | undefined,
    actorId: string | null,
    objectId: string,
    readId: string | null,
  ): Promise<{ before: Record<string, unknown> | null; after: Record<string, unknown>; revision: number }> {
    const current = await this.find(tx, identity, true);
    if ((current?.id ?? null) !== readId || current?.revision !== expectedRevision) {
      throw conflict();
    }
    const base = await this.inheritedForms(tx, key, identity);
    const forms = { ...submitted } as Record<string, string>;
    let after: OverrideRecord;
    if (current === undefined) {
      const inserted = (await tx.execute(
        `insert into "translation_overrides" ("id", "surface", "namespace", "key", "language", "sales_channel_id", ` +
          `"shape", "forms", "base_hash", "base_forms_at_save", "status", "revision", "created_at", "updated_at", "updated_by") ` +
          `values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, 'current', 1, now(), now(), ?) ` +
          `on conflict do nothing returning ${COLUMNS}`,
        [
          objectId,
          identity.surface,
          identity.namespace,
          identity.key,
          identity.language,
          identity.salesChannelId,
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
    const revision = await bumpRevision(tx);
    return { before: current ? stateOf(current) : null, after: stateAfter(after, current), revision };
  }

  /**
   * After an import's commit: one announcement per namespace, language and
   * scope it wrote, at the import's one revision, and one re-derivation of the
   * channel rows beneath each namespace and language it wrote at the instance.
   */
  private async afterBatch(written: ReadonlyArray<{ identity: TranslationOverrideIdentity; revision: number }>): Promise<void> {
    const revision = Math.max(0, ...written.map((entry) => entry.revision));
    const announced = new Map<string, TranslationChange>();
    const derived = new Map<string, TranslationOverrideIdentity>();
    // A storefront change also posts the storefront's cache tags, once per language and scope (WP-7, FR-052).
    const revalidated = new Map<string, { language: string; salesChannelId: string | null }>();
    for (const { identity } of written) {
      announced.set(`${identity.surface}\u0000${identity.namespace}\u0000${identity.language}\u0000${identity.salesChannelId ?? ''}`, {
        surface: identity.surface,
        namespace: identity.namespace,
        language: identity.language,
        salesChannelId: identity.salesChannelId,
        revision,
      });
      if (identity.surface === 'storefront') {
        revalidated.set(`${identity.language}\u0000${identity.salesChannelId ?? ''}`, {
          language: identity.language,
          salesChannelId: identity.salesChannelId,
        });
      }
      if (identity.salesChannelId === null) derived.set(`${identity.surface}\u0000${identity.namespace}\u0000${identity.language}`, identity);
    }
    for (const change of announced.values()) {
      await this.safely({ ...change, key: '*' }, () => this.deps.publishChange(change));
    }
    for (const identity of derived.values()) {
      await this.safely(identity, async () => {
        const result = await this.deps.deriveStatuses({
          surface: identity.surface,
          namespace: identity.namespace,
          language: identity.language,
        });
        for (const touched of result.touched) {
          if (touched.salesChannelId === null) continue;
          await this.deps.publishChange({
            surface: identity.surface,
            namespace: touched.namespace,
            language: touched.language,
            salesChannelId: touched.salesChannelId,
            revision,
          });
          if (identity.surface === 'storefront') {
            revalidated.set(`${touched.language}\u0000${touched.salesChannelId}`, {
              language: touched.language,
              salesChannelId: touched.salesChannelId,
            });
          }
        }
      });
    }
    for (const change of revalidated.values()) {
      await this.safely({ surface: 'storefront', namespace: '*', key: '*', ...change }, async () =>
        this.deps.revalidateStorefront?.(change),
      );
    }
  }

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

  /** The overrides at `identities`, by {@link identityId}; locked for update when asked. */
  private async findMany(
    em: EntityManager,
    identities: readonly TranslationOverrideIdentity[],
    lock: boolean,
  ): Promise<Map<string, OverrideRecord>> {
    const found = new Map<string, OverrideRecord>();
    const unique = [...new Map(identities.map((identity) => [identityId(identity), identity])).values()];
    for (let i = 0; i < unique.length; i += WRITE_CHUNK) {
      const chunk = unique.slice(i, i + WRITE_CHUNK).map((identity) => ({
        surface: identity.surface,
        namespace: identity.namespace,
        key: identity.key,
        language: identity.language,
        sales_channel_id: identity.salesChannelId,
      }));
      const rows = (await em.execute(
        `select ${columnsOf('o')} from "translation_overrides" o ` +
          `join jsonb_to_recordset(?::jsonb) as r("surface" text, "namespace" text, "key" text, "language" text, "sales_channel_id" uuid) ` +
          `on o."surface" = r."surface" and o."namespace" = r."namespace" and o."key" = r."key" and o."language" = r."language" ` +
          `and o."sales_channel_id" is not distinct from r."sales_channel_id"${lock ? ' for update of o' : ''}`,
        [JSON.stringify(chunk)],
      )) as OverrideRecord[];
      for (const row of rows) found.set(identityId(identityOfRecord(row)), row);
    }
    return found;
  }

  /** New overrides, a statement per chunk; a row another save inserted meanwhile is not returned. */
  private async insertMany(tx: EntityManager, plans: readonly PlannedWrite[], actorId: string | null): Promise<OverrideRecord[]> {
    const rows: OverrideRecord[] = [];
    for (let i = 0; i < plans.length; i += WRITE_CHUNK) {
      const chunk = plans.slice(i, i + WRITE_CHUNK).map((plan) => ({
        id: randomUUID(),
        surface: plan.change.identity.surface,
        namespace: plan.change.identity.namespace,
        key: plan.change.identity.key,
        language: plan.change.identity.language,
        sales_channel_id: plan.change.identity.salesChannelId,
        shape: plan.key.shape,
        forms: plan.change.forms,
        base_hash: hashOf(plan.key, plan.base),
        base_forms_at_save: plan.base,
      }));
      rows.push(
        ...((await tx.execute(
          `insert into "translation_overrides" ("id", "surface", "namespace", "key", "language", "sales_channel_id", ` +
            `"shape", "forms", "base_hash", "base_forms_at_save", "status", "revision", "created_at", "updated_at", "updated_by") ` +
            `select r."id", r."surface", r."namespace", r."key", r."language", r."sales_channel_id", r."shape", r."forms", ` +
            `r."base_hash", r."base_forms_at_save", 'current', 1, now(), now(), ?::uuid ` +
            `from jsonb_to_recordset(?::jsonb) as r("id" uuid, "surface" text, "namespace" text, "key" text, "language" text, ` +
            `"sales_channel_id" uuid, "shape" text, "forms" jsonb, "base_hash" text, "base_forms_at_save" jsonb) ` +
            `on conflict do nothing returning ${COLUMNS}`,
          [actorId, JSON.stringify(chunk)],
        )) as OverrideRecord[]),
      );
    }
    return rows;
  }

  /** Changed overrides, a statement per chunk: the row's own revision moves by one, its status is `current`. */
  private async updateMany(tx: EntityManager, plans: readonly PlannedWrite[], actorId: string | null): Promise<OverrideRecord[]> {
    const rows: OverrideRecord[] = [];
    for (let i = 0; i < plans.length; i += WRITE_CHUNK) {
      const chunk = plans.slice(i, i + WRITE_CHUNK).map((plan) => ({
        id: plan.existing!.id,
        shape: plan.key.shape,
        forms: plan.change.forms,
        base_hash: hashOf(plan.key, plan.base),
        base_forms_at_save: plan.base,
      }));
      rows.push(
        ...((await tx.execute(
          `update "translation_overrides" o set "shape" = r."shape", "forms" = r."forms", "base_hash" = r."base_hash", ` +
            `"base_forms_at_save" = r."base_forms_at_save", "status" = 'current', "revision" = o."revision" + 1, ` +
            `"updated_at" = now(), "updated_by" = ?::uuid ` +
            `from jsonb_to_recordset(?::jsonb) as r("id" uuid, "shape" text, "forms" jsonb, "base_hash" text, "base_forms_at_save" jsonb) ` +
            `where o."id" = r."id" returning ${columnsOf('o')}`,
          [actorId, JSON.stringify(chunk)],
        )) as OverrideRecord[]),
      );
    }
    return rows;
  }

  private async find(
    em: EntityManager,
    identity: TranslationOverrideIdentity,
    lock = false,
  ): Promise<OverrideRecord | undefined> {
    return findOverrideRecord(em, identity, lock);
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

const COLUMN_NAMES = [
  'id',
  'surface',
  'namespace',
  'key',
  'language',
  'sales_channel_id',
  'shape',
  'forms',
  'base_hash',
  'base_forms_at_save',
  'status',
  'revision',
] as const;

const COLUMNS = COLUMN_NAMES.map((name) => `"${name}"`).join(', ');

/** The columns qualified by a table alias, for a statement that joins a record set. */
function columnsOf(alias: string): string {
  return COLUMN_NAMES.map((name) => `${alias}."${name}"`).join(', ');
}

/** Rows an import reads or writes per statement. */
const WRITE_CHUNK = 1000;

/** One override an import writes, with what it inherits and what was stored. */
interface PlannedWrite {
  readonly change: TranslationImportChange;
  readonly key: CatalogueKey;
  readonly base: Forms;
  readonly existing: OverrideRecord | undefined;
}

function identityId(identity: { surface: string; namespace: string; key: string; language: string; salesChannelId: string | null }): string {
  return [identity.surface, identity.namespace, identity.key, identity.language, identity.salesChannelId ?? ''].join('\u0000');
}

function identityOfRecord(row: OverrideRecord): TranslationOverrideIdentity {
  return { surface: row.surface as TranslationSurface, namespace: row.namespace, key: row.key, language: row.language, salesChannelId: row.sales_channel_id };
}

/** The hash `OverrideStatusDeriver` compares: the text of a message, the forms of a group. */
function hashOf(key: CatalogueKey, forms: Forms): string {
  return baseHashOf(key.shape === 'plural' ? forms : (forms['other'] ?? ''));
}

/**
 * Rename one override inside an audited Command (`i18n.translation_override.renamed`).
 * Shared between the DI-composed {@link TranslationOverrideCommands.rename} and
 * the standalone `module:install` lifecycle participant.
 */
export async function renameTranslationOverride(
  commandBus: Pick<CommandBus, 'run'>,
  move: { readonly id: string; readonly from: string; readonly to: string },
): Promise<boolean> {
  return commandBus.run<boolean>({
    action: TRANSLATION_OVERRIDE_ACTIONS.renamed,
    objectType: TRANSLATION_OVERRIDE_OBJECT_TYPE,
    objectId: move.id,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      const rows = (await tx.execute(
        `select ${COLUMNS} from "translation_overrides" where "id" = ? for update`,
        [move.id],
      )) as OverrideRecord[];
      const current = rows[0];
      if (current === undefined || current.key !== move.from) return { result: false, skipAudit: true };
      const target = await findOverrideRecord(tx, {
        surface: current.surface as TranslationOverrideIdentity['surface'],
        namespace: current.namespace,
        key: move.to,
        language: current.language,
        salesChannelId: current.sales_channel_id,
      });
      if (target !== undefined) return { result: false, skipAudit: true };
      const updated = (await tx.execute(
        `update "translation_overrides" set "key" = ?, "revision" = "revision" + 1, "updated_at" = now(), "updated_by" = null ` +
          `where "id" = ? returning ${COLUMNS}`,
        [move.to, current.id],
      )) as OverrideRecord[];
      await bumpRevision(tx);
      return { result: true, before: stateOf(current), after: stateAfter(updated[0]!, current, RENAME_COMPARED) };
    },
  });
}

async function findOverrideRecord(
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
function stateAfter(
  row: OverrideRecord,
  previous: OverrideRecord | undefined,
  compared: readonly string[] = COMPARED,
): Record<string, unknown> {
  const state = stateOf(row);
  const before = previous === undefined ? null : stateOf(previous);
  state['changedFields'] = compared.filter(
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
