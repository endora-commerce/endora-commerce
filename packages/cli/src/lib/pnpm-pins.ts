/**
 * The entries of an instance that decide a library's version from outside the package that
 * asks for it: pnpm's `overrides` and its catalogs. A lockfile without the old version and a
 * newer declared range change nothing while one of these holds the library back, so the
 * upgrade has to name the entry (issue #4027).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PnpmPin {
  readonly file: string;
  /** Where in the file: `overrides`, `pnpm.overrides`, `resolutions`, `catalog`, `catalogs.<name>`. */
  readonly where: string;
  /** The library the entry is about. */
  readonly name: string;
  readonly spec: string;
  /** Whether it holds for every request, or only for some (`parent>name`, `name@<range>`). */
  readonly always: boolean;
}

const unquoted = (text: string): string => text.replace(/^(['"])(.*)\1$/, '$2');

function pin(file: string, where: string, selector: string, spec: string): PnpmPin {
  const last = selector.split(/(?<=[^>\s])>(?=[^=\s])/).at(-1)!;
  const name = /^(?:@[^/]+\/)?[^@]+/.exec(last)?.[0] ?? last;
  return { file, where, name, spec, always: name === selector };
}

/** Every pin of the tree at `dir`, from its `pnpm-workspace.yaml` and its `package.json`. */
export function pnpmPins(dir: string): readonly PnpmPin[] {
  const pins: PnpmPin[] = [];
  const workspace = join(dir, 'pnpm-workspace.yaml');
  let block = '';
  let named = '';
  for (const line of existsSync(workspace) ? readFileSync(workspace, 'utf8').split(/\r?\n/) : []) {
    const entry = /^( *)('[^']+'|"[^"]+"|[^\s#'"][^:#]*):(?:\s+('[^']*'|"[^"]*"|[^#]*?))?\s*(?:#.*)?$/.exec(line);
    if (entry === null) continue;
    const [, indent, key, value = ''] = entry;
    if (indent === '') {
      block = key!;
      named = '';
    } else if (block === 'catalogs' && value === '') {
      named = unquoted(key!);
    } else if (value !== '' && (block === 'overrides' || block === 'catalog' || (block === 'catalogs' && named !== ''))) {
      pins.push(pin(workspace, named === '' ? block : `catalogs.${named}`, unquoted(key!), unquoted(value)));
    }
  }
  const file = join(dir, 'package.json');
  if (existsSync(file)) {
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
      readonly pnpm?: { readonly overrides?: Record<string, unknown> };
      readonly resolutions?: Record<string, unknown>;
    };
    for (const [where, entries] of [
      ['pnpm.overrides', manifest.pnpm?.overrides],
      ['resolutions', manifest.resolutions],
    ] as const) {
      for (const [selector, spec] of Object.entries(entries ?? {})) {
        if (typeof spec === 'string') pins.push(pin(file, where, selector, spec));
      }
    }
  }
  return pins;
}

/** The range a `catalog:` dependency stands for, or `null` when the spec is not one. */
export function catalogPin(pins: readonly PnpmPin[], name: string, spec: string): PnpmPin | null {
  if (!spec.startsWith('catalog:')) return null;
  const catalog = spec.slice('catalog:'.length);
  const where = catalog === '' || catalog === 'default' ? ['catalog', 'catalogs.default'] : [`catalogs.${catalog}`];
  return pins.find((entry) => entry.name === name && where.includes(entry.where)) ?? null;
}
