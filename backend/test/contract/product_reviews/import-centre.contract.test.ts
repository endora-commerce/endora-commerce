import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { PR_ADMIN, clearProductReviews, offerEnglishOnChannelA, readRows } from '../../helpers/seed-product-reviews.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/` T091 — the *Product reviews* file through the import/export centre's
 * routes (US4; FR-050 – FR-054): who is offered it, a sample file checked, imported and
 * imported again, and its absence while the module is off.
 */

const SAMPLE = readFileSync(
  new URL('../../fixtures/product-reviews/import-sample.csv', import.meta.url),
  'utf8',
);
const IMPORT = '/api/v1/admin/import/product-reviews';
const EXPORT = '/api/v1/admin/export/product-reviews.csv';
type Cookies = { b2b_session: string };

describe('product_reviews — the file in the import/export centre', () => {
  let h: BackendServerHandle;
  let reader: Awaited<ReturnType<typeof seedCrmAdmin>>;
  let importer: Awaited<ReturnType<typeof seedCrmAdmin>>;
  /** Holds both permissions and works in Polish. */
  let polish: Awaited<ReturnType<typeof seedCrmAdmin>>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await offerEnglishOnChannelA(h);
    reader = await seedCrmAdmin(h.em(), 'reviews-read', ['product_reviews:read']);
    importer = await seedCrmAdmin(h.em(), 'reviews-import', ['product_reviews:import']);
    polish = await seedCrmAdmin(h.em(), 'reviews-pl', ['product_reviews:read', 'product_reviews:import']);
    const language = await h.app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      cookies: polish.cookies,
      payload: { preferredLanguage: 'pl' },
    });
    expect(language.statusCode, language.body).toBe(200);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
  });

  afterAll(async () => {
    reader?.undo();
    importer?.undo();
    polish?.undo();
    await teardownBackendServer(h);
  });

  const entity = async (cookies: Cookies = PR_ADMIN) => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().data.entities as Array<{ name: string; canExport: boolean; canImport: boolean }>).find((row) => row.name === 'product-reviews');
  };
  const send = (csv: string | Buffer, query = '', cookies: Cookies = PR_ADMIN) =>
    h.app.inject({ method: 'POST', url: `${IMPORT}${query}`, headers: { 'content-type': 'text/csv' }, cookies, payload: csv });
  const get = (cookies: Cookies = PR_ADMIN) => h.app.inject({ method: 'GET', url: EXPORT, cookies });
  const count = async () => Number((await readRows<{ n: string }>(h, `select count(*) as n from "product_reviews"`))[0]!.n);

  it('offers each direction to the holder of its permission only', async () => {
    expect(await entity(reader.cookies)).toMatchObject({ canExport: true, canImport: false });
    expect(await entity(importer.cookies)).toMatchObject({ canExport: false, canImport: true });
    expect((await get(reader.cookies)).statusCode).toBe(200);
    expect((await get(importer.cookies)).statusCode).toBe(403);
    expect((await send(SAMPLE, '?dryRun=true', reader.cookies)).statusCode).toBe(403);
    expect((await send(SAMPLE, '?dryRun=true', importer.cookies)).statusCode).toBe(200);
  });

  it('checks the sample file, applies it, and adds nothing when it is sent again', async () => {
    const refused = [
      { rowNumber: 4, outcome: 'refused', code: 'unknown_sku', message: 'Żaden produkt nie ma SKU „NO-SUCH-SKU”.' },
      { rowNumber: 5, outcome: 'refused', code: 'invalid_rating', message: 'Ocena „6” nie jest liczbą od 1 do 5.' },
      { rowNumber: 7, outcome: 'refused', code: 'invalid_author_name', message: expect.not.stringContaining('kontakt@example.com') },
    ];
    const checked = await send(SAMPLE, '?dryRun=true&fileName=sample.csv', polish.cookies);
    expect(checked.statusCode, checked.body).toBe(200);
    expect(checked.json().data).toMatchObject({ dryRun: true, summary: { created: 3, unchanged: 1, refused: 3 }, rows: refused });
    expect(await count()).toBe(0);

    const applied = await send(SAMPLE, '?fileName=sample.csv', polish.cookies);
    expect(applied.json().data).toMatchObject({ imported: 3, summary: { created: 3, unchanged: 1, refused: 3 }, rows: refused });
    expect(await count()).toBe(3);

    const again = await send(SAMPLE);
    expect(again.json().data).toMatchObject({ imported: 0, summary: { created: 0, unchanged: 4, refused: 3 } });
    expect(await count()).toBe(3);

    const exported = await get();
    expect(exported.headers['content-type']).toContain('text/csv');
    expect((await send(exported.body)).json().data).toMatchObject({ imported: 0, summary: { unchanged: 3, refused: 0 } });
  });

  it('refuses a Windows-1250 file whole, naming its first row that is not UTF-8', async () => {
    const [header, line] = SAMPLE.split('\n');
    const body = Buffer.concat([
      Buffer.from(`${header}\n${line!.replace(/[^\x00-\x7f]/g, 'x')}\n`),
      // `ż` is 0xBF in Windows-1250, which is not UTF-8.
      Buffer.from(`${line!.replace('1001', '1002').replace(/[^\x00-\x7f]/g, '\u00bf')}\n`, 'latin1'),
    ]);
    for (const query of ['?dryRun=true', '']) {
      const res = await send(body, query, polish.cookies);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ code: 'not_utf8', row: 3 }] });
    }
    expect(await count()).toBe(0);
  });

  it('reads the same reviews from a file separated by semicolons', async () => {
    const cell = (value: string) => (/[";\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
    const semicolons = `\uFEFF${parseCsv(SAMPLE).map((row) => row.map(cell).join(';')).join('\n')}\n`;
    expect(semicolons.split('\n')[0]).not.toContain(',');
    const res = await send(semicolons, '', polish.cookies);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ imported: 3, summary: { created: 3, unchanged: 1, refused: 3 } });
    // The comma-separated original then holds nothing new: both files were read as the same reviews.
    expect((await send(SAMPLE)).json().data).toMatchObject({ imported: 0, summary: { created: 0, unchanged: 4, refused: 3 } });
  });

  it('takes a file larger than the other entities may send, and no option of theirs', async () => {
    const [header, line] = SAMPLE.split('\n');
    const large = `${header}\n${Array.from({ length: 500 }, (_, i) => line!.replace('1001', `big-${i}`).replace('Używam', 'u'.repeat(4_500))).join('\n')}\n`;
    expect(Buffer.byteLength(large)).toBeGreaterThan(2 * 1024 * 1024);
    const res = await send(large, '?dryRun=true');
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().data.summary).toMatchObject({ created: 500, refused: 0 });
    expect((await send(SAMPLE, '?flattenChains=true')).statusCode).toBe(400);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)('while the module is off (%s) the centre has no such entity', async (axis) => {
    await withModuleOff('product_reviews', axis, async () => {
      expect(await entity()).toBeUndefined();
      expect((await get()).statusCode).toBe(404);
      expect((await send(SAMPLE)).statusCode).toBe(404);
    });
  });
});
