import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Client } from 'pg';
import { createQuoteLinesCollection } from '../../../../packages/modules/quote_requests/src/backend/document/quote-lines.js';
import { Migration20261210T164537DocumentTemplatesQuoteLineDescriptionDetail } from '@endora-commerce/mod-document-templates/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/208-quote-line-editing/` T050 (FR-002 as amended, research R-12,
 * contract `document.md` §3) — a stored quote template gains the line
 * description in its Line items table's detail row, after the customer's note,
 * when that row is switched on and has room. A row switched off, absent or full
 * is the operator's and stays; those templates are named in a NOTICE.
 *
 * Each case runs in a transaction that is rolled back; the statements come
 * from the migration class.
 */

const QUOTE = 'quote_requests.quote_request';
const NOTE = { field: 'lineNote', label: '', visibleWhen: { op: 'has_value' } };
const SKU = { field: 'sku', label: 'SKU' };
const description = (label: string) => ({ field: 'lineDescription', label, visibleWhen: { op: 'has_value' } });

type Node = { type: string; props: Record<string, unknown> };
type Tree = { root: { props: object }; content: Node[]; zones: Record<string, Node[]> };
type Stored = { schemaVersion: number; languages: Record<string, Tree> };

function table(detailRow: unknown, extra: Record<string, unknown> = {}): Node {
  return {
    type: 'document_templates.ItemsTable',
    props: { id: 'lines-table', collection: 'lines', columns: [], ...(detailRow === undefined ? {} : { detailRow }), ...extra },
  };
}
const row = (entries: unknown[], enabled = true) => ({ enabled, entries, separator: ' · ', italics: true, fontSize: 7 });
const tree = (content: Node[], zones: Record<string, Node[]> = {}): Tree => ({ root: { props: {} }, content, zones });

describe('document_templates — quote line description detail migration (208 T050)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.beginTx();
  });

  const queries = async (em: EntityManager): Promise<string[]> => {
    const m = new Migration20261210T164537DocumentTemplatesQuoteLineDescriptionDetail(em.getDriver(), em.config);
    await m.up();
    return m.getQueries().map((query) => query as string);
  };
  async function up(em: EntityManager): Promise<void> {
    for (const query of await queries(em)) await em.execute(query);
  }

  async function insert(em: EntityManager, documentType: string, name: string, content: Stored): Promise<string> {
    const rows = await em.execute<Array<{ id: string }>>(
      `insert into "document_templates" ("id", "document_type", "name", "sales_channel_id", "content", "version", "updated_at")
       values (gen_random_uuid(), ?, ?, null, ?::jsonb, 4, '2026-01-01T00:00:00Z') returning "id"`,
      [documentType, name, JSON.stringify(content)],
    );
    return rows[0]!.id;
  }

  async function read(em: EntityManager, id: string): Promise<{ version: number; updated_at: string | Date; content: Stored }> {
    const rows = await em.execute<Array<{ version: number; updated_at: string | Date; content: Stored }>>(
      `select "version", "updated_at", "content" from "document_templates" where "id" = ?`,
      [id],
    );
    return rows[0]!;
  }

  const entriesOf = (content: Stored, language: string, zone?: string) => {
    const nodes = zone ? content.languages[language]!.zones[zone]! : content.languages[language]!.content;
    return (nodes.find((node) => node.type === 'document_templates.ItemsTable')!.props['detailRow'] as { entries: unknown[] }).entries;
  };

  const inTx = async (fn: (em: EntityManager) => Promise<void>) => {
    try {
      await fn(db.em());
    } finally {
      await db.rollbackTx();
    }
  };

  it('inserts the entry after lineNote, Opis in a Polish tree and Description elsewhere, bumping the version', () =>
    inTx(async (em) => {
      const id = await insert(em, QUOTE, '208 after note', {
        schemaVersion: 1,
        languages: { 'pl-PL': tree([table(row([NOTE, SKU]))]), 'en-US': tree([table(row([NOTE, SKU]))]) },
      });
      await up(em);
      const stored = await read(em, id);
      expect(stored.version).toBe(5);
      expect(new Date(stored.updated_at).getTime()).not.toBe(new Date('2026-01-01T00:00:00Z').getTime());
      expect(entriesOf(stored.content, 'pl-PL')).toEqual([NOTE, description('Opis'), SKU]);
      expect(entriesOf(stored.content, 'en-US')).toEqual([NOTE, description('Description'), SKU]);
    }));

  it('appends it when there is no lineNote entry, and walks the zones; a table with no collection is the quote’s', () =>
    inTx(async (em) => {
      const noCollection = table(row([SKU]));
      delete noCollection.props['collection'];
      const id = await insert(em, QUOTE, '208 append', {
        schemaVersion: 1,
        languages: { 'en-US': tree([noCollection], { 'col-1:left': [table(row([]))] }) },
      });
      await up(em);
      const stored = await read(em, id);
      expect(entriesOf(stored.content, 'en-US')).toEqual([SKU, description('Description')]);
      expect(entriesOf(stored.content, 'en-US', 'col-1:left')).toEqual([description('Description')]);
    }));

  it('leaves a row switched off, an absent row and a full row as they are, and names those templates', async () => {
    // A NOTICE is a connection's message, so this case runs on a connection of its own.
    await db.rollbackTx();
    const client = new Client({ connectionString: process.env['DATABASE_URL'] });
    const notices: string[] = [];
    client.on('notice', (notice) => notices.push(notice.message ?? ''));
    await client.connect();
    try {
      await client.query('begin');
      const full = Array.from({ length: 8 }, (_, i) => ({ field: `attributes.a${i}`, label: '' }));
      const insertRow = async (name: string, content: Stored) =>
        (
          await client.query<{ id: string }>(
            `insert into "document_templates" ("id", "document_type", "name", "sales_channel_id", "content", "version")
             values (gen_random_uuid(), $1, $2, null, $3::jsonb, 4) returning "id"`,
            [QUOTE, name, JSON.stringify(content)],
          )
        ).rows[0]!.id;
      const off = await insertRow('208 off', { schemaVersion: 1, languages: { 'pl-PL': tree([table(row([NOTE], false))]) } });
      const absent = await insertRow('208 absent', { schemaVersion: 1, languages: { 'pl-PL': tree([table(undefined)]) } });
      const atMax = await insertRow('208 full', { schemaVersion: 1, languages: { 'pl-PL': tree([table(row(full))]) } });
      const before = await client.query(`select "id", "version", "content" from "document_templates" where "id" = any($1) order by "id"`, [
        [off, absent, atMax],
      ]);
      const m = new Migration20261210T164537DocumentTemplatesQuoteLineDescriptionDetail(db.orm.em.getDriver(), db.orm.config);
      await m.up();
      for (const query of m.getQueries()) await client.query(query as string);
      const after = await client.query(`select "id", "version", "content" from "document_templates" where "id" = any($1) order by "id"`, [
        [off, absent, atMax],
      ]);
      expect(after.rows).toEqual(before.rows);
      const named = notices.find((message) => message.includes('left without the line description'));
      expect(named, notices.join('\n')).toBeDefined();
      for (const id of [off, absent, atMax]) expect(named!).toContain(id);
    } finally {
      await client.query('rollback').catch(() => undefined);
      await client.end();
    }
  });

  it('a row with 7 entries has room: the description becomes the 8th', () =>
    inTx(async (em) => {
      const seven = Array.from({ length: 7 }, (_, i) => ({ field: `attributes.a${i}`, label: '' }));
      const id = await insert(em, QUOTE, '208 seven', { schemaVersion: 1, languages: { 'en-US': tree([table(row(seven))]) } });
      await up(em);
      const stored = await read(em, id);
      expect(entriesOf(stored.content, 'en-US')).toEqual([...seven, description('Description')]);
      expect(stored.version).toBe(5);
    }));

  it('an entry already there, another document type and a second run change nothing — version and updated_at kept', () =>
    inTx(async (em) => {
      const present = await insert(em, QUOTE, '208 present', {
        schemaVersion: 1,
        languages: { 'pl-PL': tree([table(row([description('Mine'), NOTE]))]) },
      });
      const other = await insert(em, 'invoices.invoice', '208 other', {
        schemaVersion: 1,
        languages: { 'pl-PL': tree([table(row([NOTE]))]) },
      });
      const twice = await insert(em, QUOTE, '208 twice', {
        schemaVersion: 1,
        languages: { 'pl-PL': tree([table(row([NOTE]))]) },
      });
      const presentBefore = await read(em, present);
      const otherBefore = await read(em, other);
      await up(em);
      const once = await read(em, twice);
      await up(em);
      expect(await read(em, present)).toEqual(presentBefore);
      expect(await read(em, other)).toEqual(otherBefore);
      expect(await read(em, twice)).toEqual(once);
      expect(once.version).toBe(5);
    }));

  it('every rewritten template still validates against the quote type’s field catalogue', () =>
    inTx(async (em) => {
      const id = await insert(em, QUOTE, '208 valid', {
        schemaVersion: 1,
        languages: { 'pl-PL': tree([table(row([NOTE]))]), 'en-US': tree([table(row([NOTE]))]) },
      });
      await up(em);
      const stored = await read(em, id);
      const lines = createQuoteLinesCollection({ attributes: async () => [] } as never);
      for (const language of ['pl-PL', 'en-US']) {
        const paths = new Set((await lines.fields(language)).map((field) => field.path));
        for (const entry of entriesOf(stored.content, language) as Array<{ field: string }>) expect(paths.has(entry.field)).toBe(true);
      }
    }));
});
