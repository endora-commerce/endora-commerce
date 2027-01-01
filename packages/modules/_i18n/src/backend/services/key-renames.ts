import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntityManager } from '@mikro-orm/postgresql';
import { TranslationKeyRenamesSchema, isSourcePluralGroup, type TranslationBundleEntries } from '@endora-commerce/contracts';

/**
 * Spec 206 WP-9 (FR-071) — declared key renames.
 *
 * A module that renames a key may ship `<bundlesDir>/renames.json`,
 * `{ "old.key": "new.key" }` (a plural group by its base key), so that the
 * overrides operators wrote for the old key follow it. On every reconcile —
 * boot and `i18n:reload`; `module:install` refreshes the bundles only and
 * leaves this to the next of them (issue #2483) — each override whose key is a
 * rename source moves to the target, one `i18n.translation_override.renamed`
 * Command each, run by the system. An override is left where it is when:
 *
 *   - `target_missing` — the module's English bundle has no such key: the
 *     status derivation then lists the override `orphaned`, as it does for any
 *     removed key;
 *   - `target_taken` — an override of the target already exists at the same
 *     language and scope: the operator's text for the new key wins, the old
 *     one is left `orphaned` to be read and deleted.
 *
 * A chain (`a → b`, `b → c`) is followed to its end, so an instance that skipped
 * a release still lands on the current key; a cycle is refused. The file is
 * read with the bundles and is not a language bundle.
 */

/** The file name beside the language bundles. */
export const KEY_RENAMES_FILE = 'renames.json';

export class KeyRenamesLoadError extends Error {
  constructor(
    public readonly moduleId: string,
    public readonly reason: 'parse-failed' | 'invalid-shape' | 'cycle',
    message: string,
    public readonly path: string,
  ) {
    super(message);
    this.name = 'KeyRenamesLoadError';
  }
}

export interface KeyRenamesLoaderOptions {
  readFile?: (path: string) => string;
  fileExists?: (path: string) => boolean;
}

/** A module's renames, each source mapped to the end of its chain; empty without the file. */
export function loadKeyRenames(
  moduleId: string,
  modulePath: string,
  bundlesDir: string,
  opts: KeyRenamesLoaderOptions = {},
): ReadonlyMap<string, string> {
  const readFile = opts.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const fileExists = opts.fileExists ?? existsSync;
  const path = join(modulePath, bundlesDir, KEY_RENAMES_FILE);
  if (!fileExists(path)) return new Map();

  let content: unknown;
  try {
    content = JSON.parse(readFile(path));
  } catch (err) {
    throw new KeyRenamesLoadError(
      moduleId,
      'parse-failed',
      `[i18n] module "${moduleId}" ${KEY_RENAMES_FILE} is not valid JSON: ${(err as Error).message}`,
      path,
    );
  }
  const parsed = TranslationKeyRenamesSchema.safeParse(content);
  if (!parsed.success) {
    throw new KeyRenamesLoadError(
      moduleId,
      'invalid-shape',
      `[i18n] module "${moduleId}" ${KEY_RENAMES_FILE} must map each old key to a different new key`,
      path,
    );
  }

  const direct = new Map(Object.entries(parsed.data));
  const resolved = new Map<string, string>();
  for (const from of direct.keys()) {
    const seen = new Set([from]);
    let to = direct.get(from)!;
    while (direct.has(to)) {
      if (seen.has(to)) {
        throw new KeyRenamesLoadError(
          moduleId,
          'cycle',
          `[i18n] module "${moduleId}" ${KEY_RENAMES_FILE} renames "${from}" in a cycle`,
          path,
        );
      }
      seen.add(to);
      to = direct.get(to)!;
    }
    resolved.set(from, to);
  }
  return resolved;
}

/** One stored override of the namespace, as a rename reads it. */
export interface RenameCandidate {
  readonly id: string;
  readonly key: string;
  readonly language: string;
  readonly salesChannelId: string | null;
}

export interface KeyRenamePlan {
  readonly moves: Array<{ row: RenameCandidate; to: string }>;
  readonly left: Array<{ row: RenameCandidate; to: string; reason: 'target_missing' | 'target_taken' }>;
}

/**
 * Which overrides move. `rows` are the namespace's stored overrides (sources
 * and anything already at a target); `keyExists` answers whether the module's
 * English bundle has a key — a message or a plural group's base.
 */
export function planKeyRenames(input: {
  readonly renames: ReadonlyMap<string, string>;
  readonly rows: readonly RenameCandidate[];
  readonly keyExists: (key: string) => boolean;
}): KeyRenamePlan {
  const slot = (key: string, row: RenameCandidate): string => `${key}\u0000${row.language}\u0000${row.salesChannelId ?? ''}`;
  const taken = new Set(input.rows.filter((row) => !input.renames.has(row.key)).map((row) => slot(row.key, row)));
  const moves: KeyRenamePlan['moves'] = [];
  const left: KeyRenamePlan['left'] = [];
  for (const row of input.rows) {
    const to = input.renames.get(row.key);
    if (to === undefined) continue;
    if (!input.keyExists(to)) {
      left.push({ row, to, reason: 'target_missing' });
      continue;
    }
    if (taken.has(slot(to, row))) {
      left.push({ row, to, reason: 'target_taken' });
      continue;
    }
    taken.add(slot(to, row));
    moves.push({ row, to });
  }
  return { moves, left };
}

/** A module whose bundles a reconcile read: where its `renames.json` would be. */
export interface KeyRenameSource {
  readonly moduleId: string;
  readonly modulePath: string;
  readonly bundlesDir: string;
}

export interface KeyRenamerDeps {
  readonly em: () => EntityManager;
  /** Runs the `.renamed` Command; answers whether the override moved. */
  readonly rename: (move: { readonly id: string; readonly from: string; readonly to: string }) => Promise<boolean>;
  readonly log: { info(msg: string): void; warn(msg: string): void };
}

/**
 * Applies every declared rename after a reconcile installed the bundles, and
 * before the statuses are re-derived. Log and skip, on the reconciler's
 * policy: a malformed `renames.json` or a failed move costs that module's
 * renames, never the reconcile. Reads nothing more for a module without the
 * file, and runs no Command where nothing is to move.
 */
export class KeyRenamer {
  constructor(private readonly deps: KeyRenamerDeps) {}

  async apply(sources: Iterable<KeyRenameSource>): Promise<{ moved: number; left: number }> {
    let moved = 0;
    let left = 0;
    for (const source of sources) {
      let renames: ReadonlyMap<string, string>;
      try {
        renames = loadKeyRenames(source.moduleId, source.modulePath, source.bundlesDir);
      } catch (err) {
        this.deps.log.warn(`[i18n] key renames of "${source.moduleId}" skipped: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (renames.size === 0) continue;
      try {
        const result = await this.applyModule(source.moduleId, renames);
        moved += result.moved;
        left += result.left;
      } catch (err) {
        this.deps.log.warn(`[i18n] key renames of "${source.moduleId}" did not finish: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { moved, left };
  }

  private async applyModule(namespace: string, renames: ReadonlyMap<string, string>): Promise<{ moved: number; left: number }> {
    const em = this.deps.em();
    const keys = [...new Set([...renames.keys(), ...renames.values()])];
    const rows = (await em.execute(
      `select "id", "key", "language", "sales_channel_id" from "translation_overrides" ` +
        `where "surface" = 'platform' and "namespace" = ? and "key" in (${keys.map(() => '?').join(', ')}) order by "created_at", "id"`,
      [namespace, ...keys],
    )) as Array<{ id: string; key: string; language: string; sales_channel_id: string | null }>;
    if (!rows.some((row) => renames.has(row.key))) return { moved: 0, left: 0 };

    const bundle = (await em.execute(
      `select "entries" from "translation_bundles" where "module_id" = ? and "language_code" = 'en'`,
      [namespace],
    )) as Array<{ entries: TranslationBundleEntries }>;
    const english = bundle[0]?.entries ?? {};
    const plan = planKeyRenames({
      renames,
      rows: rows.map((row) => ({ id: row.id, key: row.key, language: row.language, salesChannelId: row.sales_channel_id })),
      keyExists: (key) => Object.hasOwn(english, key) || isSourcePluralGroup(english, key),
    });
    let moved = 0;
    for (const move of plan.moves) {
      if (await this.deps.rename({ id: move.row.id, from: move.row.key, to: move.to })) moved += 1;
    }
    for (const entry of plan.left) {
      this.deps.log.info(
        `[i18n] override ${namespace}.${entry.row.key} in "${entry.row.language}" not moved to "${entry.to}" ` +
          `(${entry.reason === 'target_missing' ? 'the module has no such key' : 'that key already has an override here'}); it is kept`,
      );
    }
    if (moved > 0) this.deps.log.info(`[i18n] ${moved} override(s) of "${namespace}" moved to renamed keys`);
    return { moved, left: plan.left.length };
  }
}
