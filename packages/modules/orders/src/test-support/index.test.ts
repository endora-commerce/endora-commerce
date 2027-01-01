/**
 * Issue #3898 — the stock settlements are emptied between test files. The per-file reset reads a
 * module's `volatileTables`; this holds the declaration, and that every name in it is a table this
 * module's own migrations create, so a rename cannot leave the reset pointing at nothing.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { volatileTables } from './index.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

function tablesCreatedByOwnMigrations(): Set<string> {
  const created = new Set<string>();
  for (const file of readdirSync(migrationsDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = readFileSync(join(migrationsDir, file), 'utf8');
    for (const match of source.matchAll(/create table (?:if not exists )?"([a-z_]+)"/g)) {
      created.add(match[1]!);
    }
  }
  return created;
}

describe('orders test support', () => {
  it('declares the stock settlements, their items and their products volatile', () => {
    expect([...volatileTables].sort()).toEqual(['order_stock_settlement_items', 'order_stock_settlement_products', 'order_stock_settlements']);
  });

  it('names only tables this module creates', () => {
    const created = tablesCreatedByOwnMigrations();
    for (const table of volatileTables) expect(created, table).toContain(table);
  });
});
