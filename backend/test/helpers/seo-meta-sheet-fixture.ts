import { randomUUID } from 'node:crypto';
import type { SeoMetaImportReport, SeoMetaOverrideCommandPort, SeoMetaSheetRow, SeoSheetCellOp } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { BackendServerHandle } from './test-server.js';

/** One `seo_meta_overrides` row as the SEO sheet's tests compare it. */
export interface OverrideRow {
  id: string;
  entity_id: string;
  locale: string;
  title: string | null;
  description: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image_url: string | null;
  robots: string | null;
  canonical_kind: string | null;
  canonical_entity_type: string | null;
  canonical_entity_id: string | null;
  canonical_path: string | null;
}

export const set = (value: string): SeoSheetCellOp => ({ op: 'set', value });
export const inherit: SeoSheetCellOp = { op: 'inherit' };

/**
 * Spec 216 — categories of one test file and the SEO sheet's port over them. Overrides are written
 * and read with SQL, so what a test asserts is what is stored.
 */
export class SeoMetaSheetFixture {
  readonly categoryIds: string[] = [];
  readonly run = randomUUID().slice(0, 8);

  constructor(readonly h: BackendServerHandle) {}

  async sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
    return (await this.h.em().getConnection().execute(query, params)) as T[];
  }

  async categories(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => randomUUID());
    for (let start = 0; start < ids.length; start += 500) {
      const chunk = ids.slice(start, start + 500);
      await this.sql(
        `insert into categories (id, name, slug, created_at, updated_at) values ${chunk.map(() => `(?, '{"en-US":"C"}'::jsonb, ?, now(), now())`).join(', ')}`,
        chunk.flatMap((id) => [id, `sheet-${id}`]),
      );
    }
    this.categoryIds.push(...ids);
    return ids;
  }

  async override(entityId: string, values: Partial<OverrideRow> = {}, locale = 'pl-PL'): Promise<string> {
    const id = values.id ?? randomUUID();
    await this.sql(
      `insert into seo_meta_overrides
         (id, entity_type, entity_id, locale, title, description, og_title, og_description, og_image_url,
          robots, canonical_kind, canonical_entity_type, canonical_entity_id, canonical_path, created_at, updated_at)
       values (?, 'category', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [id, entityId, locale, values.title ?? null, values.description ?? null, values.og_title ?? null, values.og_description ?? null, values.og_image_url ?? null,
        values.robots ?? null, values.canonical_kind ?? null, values.canonical_entity_type ?? null, values.canonical_entity_id ?? null, values.canonical_path ?? null],
    );
    return id;
  }

  async overridesOf(entityId: string): Promise<OverrideRow[]> {
    return this.sql<OverrideRow>(
      `select id, entity_id, locale, title, description, og_title, og_description, og_image_url,
              robots, canonical_kind, canonical_entity_type, canonical_entity_id::text, canonical_path
         from seo_meta_overrides where entity_id = ? order by locale`,
      [entityId],
    );
  }

  row(id: string, cells: Record<string, SeoSheetCellOp>, language = 'pl-PL'): SeoMetaSheetRow {
    return { entityType: 'category', id, language, cells };
  }

  async import(rows: readonly SeoMetaSheetRow[], options: { dryRun?: boolean; fileName?: string } = {}): Promise<SeoMetaImportReport> {
    const port = this.h.container.cradle['seoMetaOverrideCommandPort'] as SeoMetaOverrideCommandPort;
    return withSystemScope('test:seo-sheet', () => port.importOverrides(rows, { dryRun: false, ...options }));
  }

  async items(importId: string): Promise<Array<{ ordinal: number; override_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>> {
    return this.sql(`select ordinal, override_id, "before", "after" from seo_meta_import_items where import_id = ? order by ordinal`, [importId]);
  }

  async audit(action: string): Promise<Array<{ object_id: string; state_before: unknown; state_after: Record<string, unknown> }>> {
    return this.sql(`select object_id, state_before, state_after from audit_log_entries where action = ? and object_type = 'seo_meta_import' order by acted_at`, [action]);
  }

  /** Between tests: no import and no override of this file's categories is left. */
  async reset(): Promise<void> {
    await this.sql(`delete from seo_meta_imports`);
    await this.sql(`delete from audit_log_entries where object_type = 'seo_meta_import'`);
    await this.sql(`delete from seo_meta_overrides where entity_type <> 'product'`);
  }

  async cleanup(): Promise<void> {
    await this.reset();
    for (let start = 0; start < this.categoryIds.length; start += 500) {
      const chunk = this.categoryIds.slice(start, start + 500);
      await this.sql(`delete from categories where id in (${chunk.map(() => '?').join(', ')})`, chunk);
    }
  }
}
