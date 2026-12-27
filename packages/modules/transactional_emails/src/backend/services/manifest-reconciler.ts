/**
 * TransactionalEmailReconciler — feature 047 (R6/US1/US5).
 *
 * At boot, upserts `transactional_emails` rows from module manifests +
 * registered defaults. Refreshes module-owned columns (name, variables,
 * defaults, ...) but NEVER touches `transactional_email_contents`, so admin
 * customizations are preserved across module-default updates (FR-027). Reports
 * a code collision when two modules declare the same email code (FR-006).
 *
 * Safe to run in two processes at once (issue #2066): the API and the worker
 * both reconcile at boot, and a missing definition is inserted idempotently —
 * see {@link insertMissing}.
 */

import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ModuleManifest } from '@endora-commerce/contracts';
import { TransactionalEmail } from '../entities/transactional-email.entity.js';
import type { EmailDefaultsRegistry } from './email-defaults-registry.js';

export class TransactionalEmailCodeCollision extends Error {
  constructor(code: string, modules: string[]) {
    super(`Transactional email code "${code}" declared by multiple modules: ${modules.join(', ')}`);
    this.name = 'TransactionalEmailCodeCollision';
  }
}

export interface ReconcileResult {
  created: number;
  updated: number;
  pruned: number;
}

export class TransactionalEmailReconciler {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly defaults: EmailDefaultsRegistry,
    private readonly fallbackLanguages: readonly string[] = ['en-US'],
  ) {}

  async reconcile(manifests: ReadonlyArray<ModuleManifest>): Promise<ReconcileResult> {
    // command-coverage-ignore: idempotent boot reconciler — seeds/updates the
    // module-declared email blocks/templates from manifests; a system bootstrap,
    // not an operator-initiated write.
    const em = this.emFactory();
    let created = 0;
    let updated = 0;

    // Detect cross-module code collisions first.
    const owners = new Map<string, string[]>();
    for (const m of manifests) {
      for (const entry of m.transactionalEmails ?? []) {
        const list = owners.get(entry.code) ?? [];
        list.push(m.id);
        owners.set(entry.code, list);
      }
    }
    for (const [code, mods] of owners) {
      if (mods.length > 1) throw new TransactionalEmailCodeCollision(code, mods);
    }

    // The modules whose e-mails were here before this boot: an e-mail one of them adds is new to a
    // running shop, not to a new one (`offAfterUpgrade`).
    const before = new Set(
      (await em.find(TransactionalEmail, {}, { fields: ['ownerModule'] })).map((row) => row.ownerModule),
    );
    em.clear();

    const missing: Declared[] = [];
    for (const m of manifests) {
      for (const entry of m.transactionalEmails ?? []) {
        const def = this.defaults.get(entry.code);
        const languages = def
          ? Object.keys(def.defaultContent && typeof def.defaultContent === 'object'
              ? ((def.defaultContent as { languages?: Record<string, unknown> }).languages ?? {})
              : {})
          : [];
        const resolvedLanguages = languages.length > 0 ? languages : [...this.fallbackLanguages];
        const declared: Declared = {
          entry,
          ownerModule: m.id,
          def,
          languages: resolvedLanguages,
          startsActive: !(entry.offAfterUpgrade === true && before.has(m.id)),
        };

        const row = await em.findOne(TransactionalEmail, { code: entry.code });
        if (!row) {
          missing.push(declared);
        } else {
          applyDeclared(row, declared);
          updated += 1;
        }
      }
    }

    if (missing.length > 0) {
      const inserted = new Set(await insertMissing(em, missing));
      created += inserted.size;
      // Issue #2066 — a code read as missing above but not inserted here was
      // inserted by another process booting beside this one (the API and the
      // worker both run this reconciler) between the read and the insert. Its
      // row is there now: re-read it and refresh it exactly as a later boot
      // would, so the outcome matches the two boots having run one after the
      // other.
      for (const declared of missing) {
        if (inserted.has(declared.entry.code)) continue;
        const row = await em.findOneOrFail(TransactionalEmail, { code: declared.entry.code });
        applyDeclared(row, declared);
        updated += 1;
      }
    }

    await em.flush();

    // Prune orphans (FR-028): definitions whose owning module is no longer
    // installed / no longer declares the code. All rows are reconciler-owned, so
    // anything not currently declared is safe to remove; the FK cascade drops
    // the associated admin customizations.
    const declaredCodes = [...owners.keys()];
    const pruned =
      declaredCodes.length > 0
        ? await em.nativeDelete(TransactionalEmail, { code: { $nin: declaredCodes } })
        : await em.nativeDelete(TransactionalEmail, {});

    return { created, updated, pruned };
  }
}

/** One declared email, resolved against the defaults registry. */
interface Declared {
  readonly entry: NonNullable<ModuleManifest['transactionalEmails']>[number];
  readonly ownerModule: string;
  readonly def: ReturnType<EmailDefaultsRegistry['get']>;
  readonly languages: string[];
  /** Only for a definition that is created now; an existing one keeps the operator's choice. */
  readonly startsActive: boolean;
}

/** Refresh the module-owned columns of an existing definition. */
function applyDeclared(row: TransactionalEmail, declared: Declared): void {
  const { entry, def } = declared;
  row.name = entry.name;
  row.ownerModule = declared.ownerModule;
  row.description = entry.description ?? null;
  row.groupCode = entry.group ?? null;
  row.variables = entry.variables ?? [];
  row.languages = declared.languages;
  if (def) {
    row.defaultSubject = def.defaultSubject;
    row.defaultContent = def.defaultContent;
  }
}

/**
 * Insert the definitions read as missing, and return the codes this call
 * actually inserted.
 *
 * `on conflict ("code") do nothing` is what makes two backends booting side by
 * side safe (issue #2066): both read "missing", both insert, and without it the
 * slower one dies on `transactional_emails_code_unique` and aborts its boot.
 * `returning` reports what this call inserted, not what it proposed, so the
 * caller can tell the codes another process got to first. The rows go in code
 * order, so two concurrent statements wait on each other's keys in the same
 * order rather than deadlocking. Same shape as the `languages` seed
 * (`LanguageSeedService.ensureSeeded`): one statement, the rows as one JSON
 * parameter, so the statement stays a literal `check:command-coverage` can read.
 */
async function insertMissing(em: EntityManager, missing: readonly Declared[]): Promise<string[]> {
  const rows = [...missing]
    .sort((a, b) => (a.entry.code < b.entry.code ? -1 : a.entry.code > b.entry.code ? 1 : 0))
    .map(({ entry, ownerModule, def, languages, startsActive }) => ({
      id: randomUUID(),
      code: entry.code,
      name: entry.name,
      ownerModule,
      description: entry.description ?? null,
      groupCode: entry.group ?? null,
      variables: entry.variables ?? [],
      languages,
      defaultSubject: def?.defaultSubject ?? {},
      defaultContent: def?.defaultContent ?? { schema_version: 1, languages: {} },
      active: startsActive,
    }));
  // command-coverage-ignore: idempotent boot reconciler — inserts the
  // module-declared email definitions that are absent; a system bootstrap, not
  // an operator-initiated write, and it never touches an existing row.
  const inserted = (await em.execute(
    `insert into "transactional_emails"
       ("id","code","name","owner_module","description","group_code","variables",
        "languages","default_subject","default_content","active","created_at","updated_at")
     select t."id", t."code", t."name", t."ownerModule", t."description", t."groupCode",
            t."variables", t."languages", t."defaultSubject", t."defaultContent",
            t."active", now(), now()
       from jsonb_to_recordset(?::jsonb)
         as t("id" uuid, "code" text, "name" text, "ownerModule" text, "description" text,
              "groupCode" text, "variables" jsonb, "languages" jsonb,
              "defaultSubject" jsonb, "defaultContent" jsonb, "active" boolean)
     on conflict ("code") do nothing
     returning "code"`,
    [JSON.stringify(rows)],
  )) as Array<{ code: string }>;
  return inserted.map((row) => row.code);
}
