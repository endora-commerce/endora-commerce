import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATALOG_HOOKABLE_ACTIONS, toHookableActionDeclaration } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';

/**
 * Spec 202 T049 (research R-11, H1) — every catalog Command that can move a product's status (its
 * global status, its archive flag, or a channel-scoped status cell) is declared hookable, so the
 * website rule's admission can act in the same transaction; and each of them supplies its hook
 * data through `withProductStatusHookData`. The one exception is a status writer that must never
 * be hookable (`specs/193-admin-form-extensions/` FR-113): it is listed in
 * {@link UNHOOKED_STATUS_WRITERS} with what keeps the website rule's invariant on it instead.
 *
 * The population is every action string a catalog Command writes as a literal (`action: '…'`, a
 * ternary of two literals included), and every action named by a constant (`export const
 * …_ACTION = '…'`) in the files that use that constant. Each one is classified here, both ways: a
 * new action that is not classified fails, and so does a classification whose action is gone.
 * Actions built from a parameter (the link, gallery, grouped, bundle, packaging-unit and
 * attachment helpers) are not seen by this scan; none of them writes a product's status.
 */
const SRC = fileURLToPath(new URL('..', import.meta.url));

const HOOKED = new Set(Object.values(CATALOG_HOOKABLE_ACTIONS).map((ref) => ref.action));

/**
 * Status writers that are deliberately not hookable, and what binds them instead. Spec 202 FR-059
 * forbids any window in which a reactivated product sits on a governed channel unadmitted, so
 * such a writer must refuse the reactivation itself.
 */
const UNHOOKED_STATUS_WRITERS: Record<string, string> = {
  'product.bulk_update.item':
    'each product write of a bulk edit, inline and queued (D-300.8, FR-113: never hookable, so the website ' +
    'rule cannot act on it). Covered by the refusal: a write switching on a product that is on a governed ' +
    'channel fails that product as PRODUCT_REACTIVATION_GOVERNED (spec 202 FR-059, owner 2026-11-30)',
  'product.bulk_update.restore':
    'each product Restore of a bulk edit, inline and queued (FR-113: the run is reversible, its undo archives ' +
    'again, so never hookable). Covered by the refusal inside its Command: a restore switching on a product ' +
    'that is on a governed channel fails that product as PRODUCT_REACTIVATION_GOVERNED (spec 202 FR-059)',
  'product.bulk_update.scoped_status':
    'each product channel / channel × language status of a bulk edit, inline and queued (FR-113: the run is ' +
    'reversible, its undo restores the stored cell, so never hookable). Covered by the refusal before and ' +
    'inside its Command: a channel status switching the product on at a governed channel it is on fails that ' +
    'product as PRODUCT_REACTIVATION_GOVERNED (spec 202 FR-059)',
};

/** Actions that write no global status, archive flag or channel-scoped status cell — and why. */
const NOT_STATUS_WRITERS: Record<string, string> = {
  'product.create': 'a new product; the kernel governor keeps it off governed channels (R-10), nothing to reactivate',
  'product.archive': 'archives: a product leaves, never becomes active',
  'product.delete': 'deletes: a product leaves, never becomes active',
  'product.bulk_update':
    'an audit summary only; each product runs product.bulk_update.item, product.bulk_update.restore or ' +
    'product.bulk_update.scoped_status (none hookable, UNHOOKED_STATUS_WRITERS), or product.archive',
  'product.scoped_values.copy_to_channels': 'copies text fields only (copyable), never a status — research R-11',
  'product.media.update': 'gallery and media',
  'product.content.update': 'content blocks',
  'product.url_keys.update': 'URL keys',
  'product.url_redirect.delete': 'URL redirects',
  'product_link.create': 'product links',
  'product_link.delete': 'product links',
  'product_link.reorder': 'product links',
  'product_variant.create': "a variant's SKU, attribute values and stock level; a variant has no status",
  'product_variant.update': "a variant's attribute values and stock level, never a status",
  'product_variant.delete': 'deletes a variant: it leaves, never becomes active',
  'grouped_item.create': 'grouped items',
  'grouped_item.update': 'grouped items',
  'grouped_item.delete': 'grouped items',
  'bundle_slot.create': 'bundle slots',
  'bundle_slot.update': 'bundle slots',
  'bundle_slot.delete': 'bundle slots',
  'bundle_slot_option.create': 'bundle slot options',
  'bundle_slot_option.delete': 'bundle slot options',
  'packaging_unit.reorder': 'packaging units',
  'packaging_unit.delete': 'packaging units',
  'gallery.create': 'galleries',
  'attachment_type.create': 'attachment types',
  'attachment_type.update': 'attachment types',
  'attachment_type.delete': 'attachment types',
  'catalog.attribute.create': 'attribute definitions',
  'catalog.attribute.update': 'attribute definitions',
  'catalog.attribute.delete': 'attribute definitions',
  'catalog.attribute_option.create': 'attribute options',
  'catalog.attribute_option.update': 'attribute options',
  'catalog.attribute_option.delete': 'attribute options',
  'catalog.categories.import': 'categories',
  'category.create': 'categories',
  'category.update': 'categories',
  'category.delete': 'categories',
  'category.content.update': 'category content blocks',
  'category.inventory_thresholds.set': 'category inventory thresholds',
  'catalog.product.merge_reassign': 'rewrites product audience allow-lists for an Organization merge, never a status',
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'admin' ? [] : sources(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

/**
 * Every `const …_ACTION = '…'`, exported or module-local (`scoped-values-import.ts` names its
 * action with a local constant): the constant's name and the action it names.
 */
function actionConstants(files: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(?:export\s+)?const\s+([A-Z][A-Z0-9_]*_ACTION)\s*=\s*'([a-z_.]+)'/g;
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(re)) out.set(match[1]!, match[2]!);
  }
  return out;
}

/**
 * Every action a catalog Command writes, and the files it is written in: the literal ones, and
 * the ones named by a constant — in each file that uses the constant outside an import.
 */
function literalActions(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (action: string, file: string) => out.set(action, [...(out.get(action) ?? []), relative(SRC, file)]);
  const re = /action:\s*(?:[A-Za-z_.]+\s*\?\s*)?'([a-z_.]+)'(?:\s*:\s*'([a-z_.]+)')?/g;
  const files = sources(SRC);
  const constants = actionConstants(files);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(re)) {
      for (const action of [match[1], match[2]]) {
        if (action) add(action, file);
      }
    }
    const code = text.replace(/^import[^;]*;/gms, '').replace(/(?:export\s+)?const\s+[A-Z][A-Z0-9_]*_ACTION\s*=/g, '');
    for (const [name, action] of constants) {
      if (new RegExp(`\\b${name}\\b`).test(code)) add(action, file);
    }
  }
  return out;
}

describe('catalog status writers are hookable (spec 202, T049)', () => {
  it('the manifest declares every ref of CATALOG_HOOKABLE_ACTIONS', () => {
    const declared = (manifest.hookableActions ?? []).map((d) => JSON.stringify(d));
    for (const ref of Object.values(CATALOG_HOOKABLE_ACTIONS)) {
      expect(declared, ref.action).toContain(JSON.stringify(toHookableActionDeclaration(ref)));
    }
  });

  it('every literal action is classified, and every classification is still written', () => {
    const actions = literalActions();
    expect(actions.size).toBeGreaterThan(20);
    const unclassified = [...actions.keys()]
      .filter((a) => !HOOKED.has(a) && !(a in NOT_STATUS_WRITERS) && !(a in UNHOOKED_STATUS_WRITERS))
      .sort();
    expect(
      unclassified,
      'classify each: hookable (CATALOG_HOOKABLE_ACTIONS), UNHOOKED_STATUS_WRITERS or NOT_STATUS_WRITERS, with a reason',
    ).toEqual([]);
    const stale = [...HOOKED, ...Object.keys(NOT_STATUS_WRITERS), ...Object.keys(UNHOOKED_STATUS_WRITERS)]
      .filter((a) => !actions.has(a))
      .sort();
    expect(stale, 'a classification whose action is no longer written').toEqual([]);
  });

  it('the constant-named bulk actions are seen by the scan, and no unhooked status writer is hookable', () => {
    const actions = literalActions();
    expect(actions.get('product.bulk_update.item')).toContain(join('backend', 'services', 'catalog-admin.service.ts'));
    expect(actions.get('product.bulk_update.restore')).toContain(join('backend', 'services', 'catalog-admin.service.ts'));
    expect(actions.get('product.bulk_update.scoped_status')).toContain(join('backend', 'services', 'product-scopes.service.ts'));
    for (const action of Object.keys(UNHOOKED_STATUS_WRITERS)) {
      expect(HOOKED.has(action), action).toBe(false);
      expect(action in NOT_STATUS_WRITERS, action).toBe(false);
    }
  });

  it('every hooked action supplies its hook data through withProductStatusHookData', () => {
    const actions = literalActions();
    for (const action of HOOKED) {
      // The manifest names actions for its recent-activity labels; only Command sources count.
      for (const file of (actions.get(action) ?? []).filter((f) => f !== 'manifest.ts')) {
        const text = readFileSync(join(SRC, file), 'utf8');
        expect(text.includes('withProductStatusHookData('), `${action} in ${file}`).toBe(true);
      }
    }
  });
});
