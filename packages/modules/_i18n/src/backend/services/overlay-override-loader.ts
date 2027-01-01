import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TranslationBundleEntriesSchema, type TranslationBundleEntries } from '@endora-commerce/contracts';
import type { BundleLoaderOptions } from './bundle-loader.js';

/**
 * Spec 206 (FR-005, research R3.2) — overlay override files, layer 3.
 *
 * An overlay module declaring `manifest.i18n.overridesDir` ships
 * `<overridesDir>/<namespace>.<language>.json`: flat `key → string`, plural
 * groups as suffixed keys, instance scope only. `<namespace>` is a module id as
 * `translation_bundles` stores it (`_i18n`, never the client alias `core`) or
 * `storefront`; `<language>` is a lower-case primary subtag.
 *
 * The sibling of `bundle-loader.ts`, over the same filesystem seams.
 */

export class OverlayOverrideLoadError extends Error {
  constructor(
    public readonly overlayId: string,
    public readonly reason: 'invalid-file-name' | 'alias-namespace' | 'parse-failed' | 'invalid-shape',
    message: string,
    public readonly path: string,
    public readonly issues?: unknown,
  ) {
    super(message);
    this.name = 'OverlayOverrideLoadError';
  }
}

/** `namespace → language → entries` of one overlay. */
export type OverlayOverrideFiles = Map<string, Map<string, TranslationBundleEntries>>;

export interface LoadedOverlayOverrides {
  readonly overlayId: string;
  readonly files: OverlayOverrideFiles;
}

export interface OverlayOverrideSource extends LoadedOverlayOverrides {
  /** The overlay's manifest dependencies — the merge applies a dependency first. */
  readonly dependencies: readonly string[];
}

export interface OverlayOverrideCollision {
  readonly namespace: string;
  readonly language: string;
  readonly key: string;
  /** Every overlay that sets the key, in the order they were applied. */
  readonly overlays: readonly string[];
  /** The overlay applied last, whose text is served. */
  readonly winner: string;
}

export interface MergedOverlayOverrides {
  /** `language → namespace → entries`. */
  readonly entries: Map<string, Map<string, TranslationBundleEntries>>;
  /**
   * `language → namespace → key → the overlay applied last`. Every key, a
   * single writer included — the catalogue names that module on the editor.
   */
  readonly owners: Map<string, Map<string, Record<string, string>>>;
  readonly collisions: readonly OverlayOverrideCollision[];
}

const FILE_NAME = /^([a-z_][a-z0-9_]*)\.([a-z]{2,3})\.json$/;
/** The client-facing alias of `_i18n`'s bundle; files name the stored id. */
const ALIAS_NAMESPACE = 'core';

const DEFAULT_FS: Required<BundleLoaderOptions> = {
  readFile: (p) => readFileSync(p, 'utf8'),
  readDir: (p) => readdirSync(p),
  fileExists: (p) => existsSync(p),
};

export function loadOverlayOverrides(
  overlayId: string,
  modulePath: string,
  overridesDir: string,
  opts: BundleLoaderOptions = {},
): LoadedOverlayOverrides {
  const fs = { ...DEFAULT_FS, ...opts };
  const dirPath = join(modulePath, overridesDir);
  const files: OverlayOverrideFiles = new Map();
  if (!fs.fileExists(dirPath)) return { overlayId, files };

  for (const file of fs.readDir(dirPath).filter((name) => name.endsWith('.json')).sort()) {
    const path = join(dirPath, file);
    const match = FILE_NAME.exec(file);
    if (!match) {
      throw new OverlayOverrideLoadError(
        overlayId,
        'invalid-file-name',
        `[i18n] overlay "${overlayId}" ships override file "${file}"; expected "<namespace>.<language>.json" ` +
          `with a lower-case primary language subtag (e.g. "orders.pl.json")`,
        path,
      );
    }
    const namespace = match[1] as string;
    const language = match[2] as string;
    if (namespace === ALIAS_NAMESPACE) {
      throw new OverlayOverrideLoadError(
        overlayId,
        'alias-namespace',
        `[i18n] overlay "${overlayId}" ships "${file}": "core" is the client alias of the chrome bundle; ` +
          `name the file "_i18n.${language}.json"`,
        path,
      );
    }
    let content: unknown;
    try {
      content = JSON.parse(fs.readFile(path));
    } catch (err) {
      throw new OverlayOverrideLoadError(
        overlayId,
        'parse-failed',
        `[i18n] overlay "${overlayId}" override file "${file}" is not valid JSON: ${(err as Error).message}`,
        path,
      );
    }
    const validated = TranslationBundleEntriesSchema.safeParse(content);
    if (!validated.success) {
      throw new OverlayOverrideLoadError(
        overlayId,
        'invalid-shape',
        `[i18n] overlay "${overlayId}" override file "${file}" failed validation`,
        path,
        validated.error.issues,
      );
    }
    let byLanguage = files.get(namespace);
    if (!byLanguage) {
      byLanguage = new Map();
      files.set(namespace, byLanguage);
    }
    byLanguage.set(language, validated.data);
  }
  return { overlayId, files };
}

/** Dependency order (among the given overlays), ties by id ascending. */
function applicationOrder(sources: readonly OverlayOverrideSource[]): OverlayOverrideSource[] {
  const byId = new Map(sources.map((source) => [source.overlayId, source]));
  const pending = new Map(
    sources.map((source) => [
      source.overlayId,
      new Set(source.dependencies.filter((dependency) => byId.has(dependency) && dependency !== source.overlayId)),
    ]),
  );
  const ordered: OverlayOverrideSource[] = [];
  while (pending.size > 0) {
    const ready = [...pending.entries()].filter(([, deps]) => deps.size === 0).map(([id]) => id).sort();
    // A cycle cannot pass manifest validation; should one reach here, fall back to id order.
    const next = ready[0] ?? [...pending.keys()].sort()[0]!;
    pending.delete(next);
    for (const deps of pending.values()) deps.delete(next);
    ordered.push(byId.get(next)!);
  }
  return ordered;
}

/** Apply overlays in order; the overlay applied last wins a key, and every such key is reported. */
export function mergeOverlayOverrides(sources: readonly OverlayOverrideSource[]): MergedOverlayOverrides {
  const entries = new Map<string, Map<string, Record<string, string>>>();
  const setters = new Map<string, { namespace: string; language: string; key: string; overlays: string[] }>();
  for (const source of applicationOrder(sources)) {
    for (const [namespace, byLanguage] of source.files) {
      for (const [language, fileEntries] of byLanguage) {
        let namespaces = entries.get(language);
        if (!namespaces) {
          namespaces = new Map();
          entries.set(language, namespaces);
        }
        const target = namespaces.get(namespace) ?? {};
        namespaces.set(namespace, target);
        for (const [key, text] of Object.entries(fileEntries)) {
          target[key] = text;
          const id = `${namespace}\u0000${language}\u0000${key}`;
          const setter = setters.get(id) ?? { namespace, language, key, overlays: [] };
          setter.overlays.push(source.overlayId);
          setters.set(id, setter);
        }
      }
    }
  }
  const collisions: OverlayOverrideCollision[] = [];
  const owners = new Map<string, Map<string, Record<string, string>>>();
  for (const setter of setters.values()) {
    const winner = setter.overlays[setter.overlays.length - 1]!;
    if (setter.overlays.length >= 2) collisions.push({ ...setter, winner });
    let byNamespace = owners.get(setter.language);
    if (!byNamespace) {
      byNamespace = new Map();
      owners.set(setter.language, byNamespace);
    }
    const keys = byNamespace.get(setter.namespace) ?? {};
    byNamespace.set(setter.namespace, keys);
    keys[setter.key] = winner;
  }
  return { entries, owners, collisions };
}
