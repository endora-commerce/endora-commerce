import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ImportTranslationsResponseSchema,
  TRANSLATION_CSV_COLUMNS,
  TRANSLATION_CSV_MAX_BYTES,
  TRANSLATION_CSV_MAX_ROWS,
  parseCsv,
  serializeCsv,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * Spec 206 WP-9, T090 (FR-070, FR-061, US10) — the CSV export and import of
 * the translations editor (`contracts/http-api.md` § *CSV*), end to end through
 * the composed server: the permission gates, the file the export writes, the
 * dry run that writes nothing, the real run that writes one audited
 * `i18n.translation_override.imported` Command per changed override inside one
 * transaction, and the real run that writes nothing when any row is refused.
 *
 * The keys are `newsletter`'s, so this file and the editor's contract test,
 * which clears `_i18n`'s overrides, never touch each other's rows:
 *   - `actions.openCampaigns.label` / `actions.openTags.label` — messages;
 *   - `errors.NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN` — a message with `{key}`;
 *   - `subscribers.count` — a plural group with every Polish form.
 */

const NS = 'newsletter';
const MSG = 'actions.openCampaigns.label';
const MSG2 = 'actions.openTags.label';
const WITH_KEY = 'errors.NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN';
const GROUP = 'subscribers.count';
const BASE = '/api/v1/admin/i18n/translations';

type Columns = (typeof TRANSLATION_CSV_COLUMNS)[number];

describe('the translations CSV export and import (spec 206 WP-9)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const NO_ROLE = `stub-csv-none-${stamp}`;
  const READER = `stub-csv-reader-${stamp}`;
  const WRITER = `stub-csv-writer-${stamp}`;
  let channelId = '';
  let writerId = '';

  async function request(
    method: 'GET' | 'POST',
    url: string,
    session: string,
    payload?: string,
    contentType = 'text/csv',
  ): Promise<{ status: number; headers: Record<string, unknown>; text: string; json: () => Record<string, any> }> {
    const res = await h.app.inject({
      method,
      url,
      cookies: { b2b_session: session },
      ...(payload === undefined ? {} : { payload, headers: { 'content-type': contentType } }),
    });
    return { status: res.statusCode, headers: res.headers, text: res.body, json: () => res.json() as Record<string, any> };
  }

  function file(rows: ReadonlyArray<Partial<Record<Columns, string>>>): string {
    return serializeCsv([
      [...TRANSLATION_CSV_COLUMNS],
      ...rows.map((row) =>
        TRANSLATION_CSV_COLUMNS.map(
          (column) => ({ surface: 'platform', namespace: NS, language: 'pl', channel: '', revision: '', ...row })[column] ?? '',
        ),
      ),
    ]);
  }

  async function overrides(): Promise<Array<{ id: string; key: string; sales_channel_id: string | null; forms: Record<string, string>; revision: number }>> {
    return (await h.em().execute(
      `select "id", "key", "sales_channel_id", "forms", "revision" from "translation_overrides" where "namespace" = ? order by "key"`,
      [NS],
    )) as never;
  }

  async function auditOf(objectId: string) {
    return (await h.em().execute(
      `select "action", "actor_admin_user_id", "state_before", "state_after" from "audit_log_entries" where "object_id" = ? order by "acted_at"`,
      [objectId],
    )) as Array<{ action: string; actor_admin_user_id: string | null; state_before: Record<string, any> | null; state_after: Record<string, any> | null }>;
  }

  async function clear(): Promise<void> {
    await h.em().execute(`delete from "translation_overrides" where "namespace" = ?`, [NS]);
  }

  async function save(key: string, forms: Record<string, string>, salesChannelId: string | null = null): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: `${BASE}/override`,
      cookies: { b2b_session: WRITER },
      payload: { surface: 'platform', namespace: NS, key, language: 'pl', salesChannelId, forms },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    async function admin(label: string, permissions: readonly string[]): Promise<string> {
      const role = em.create(AdminRole, { code: `csv_${label}_${stamp}`, name: `csv ${label}`, permissions: [...permissions] });
      await em.persist(role).flush();
      const account = em.create(AdminUser, {
        email: `csv-${label}-${stamp}@audit.local`,
        passwordHash: 'x'.repeat(60),
        firstName: 'Csv',
        lastName: label,
        adminRoleId: role.id,
      });
      await em.persist(account).flush();
      return account.id;
    }
    ADMIN_COOKIES[NO_ROLE] = { adminUserId: await admin('none', ['orders:read']) };
    ADMIN_COOKIES[READER] = { adminUserId: await admin('reader', ['translations:read']) };
    writerId = await admin('writer', ['translations:read', 'translations:write']);
    ADMIN_COOKIES[WRITER] = { adminUserId: writerId };
    const channel = em.create(SalesChannel, {
      code: `csv_live_${stamp}`,
      name: { en: 'csv' },
      defaultLanguage: 'en',
      languages: ['en'],
      defaultCurrency: 'PLN',
      currencies: ['PLN'],
      active: true,
    });
    await em.persist(channel).flush();
    channelId = channel.id;
    await h.salesChannels.cache.invalidateAll();
    await clear();
  });

  afterAll(async () => {
    if (h) {
      await clear();
      await h.em().execute(`delete from "sales_channels" where "id" = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  describe('permissions (FR-060)', () => {
    it('exports with translations:read and refuses it without', async () => {
      expect((await request('GET', `${BASE}/export.csv?languages=pl&namespace=${NS}`, NO_ROLE)).status).toBe(403);
      expect((await request('GET', `${BASE}/export.csv?languages=pl&namespace=${NS}`, READER)).status).toBe(200);
    });

    it('imports only with translations:write', async () => {
      const body = file([{ key: MSG, form: 'other', override: 'x' }]);
      expect((await request('POST', `${BASE}/import?dryRun=true`, READER, body)).status).toBe(403);
      expect((await request('POST', `${BASE}/import?dryRun=true`, NO_ROLE, body)).status).toBe(403);
      expect((await request('POST', `${BASE}/import?dryRun=true`, WRITER, body)).status).toBe(200);
    });
  });

  describe('export', () => {
    it('answers a CSV file named after its language and scope, with the source text and the placeholders', async () => {
      await clear();
      await save(MSG, { other: 'Kampanie' });
      const res = await request('GET', `${BASE}/export.csv?languages=pl&namespace=${NS}`, READER);
      expect(res.status).toBe(200);
      expect(String(res.headers['content-type'])).toMatch(/^text\/csv; charset=utf-8/);
      expect(String(res.headers['content-disposition'])).toMatch(/attachment; filename="translations-pl-instance\.csv"/);
      expect(res.text.charCodeAt(0)).toBe(0xfeff);
      const rows = parseCsv(res.text);
      expect(rows[0]).toEqual([...TRANSLATION_CSV_COLUMNS]);
      const cell = (key: string, form: string, column: Columns) =>
        rows.find((r) => r[2] === key && r[3] === form)?.[TRANSLATION_CSV_COLUMNS.indexOf(column)];
      expect(cell(MSG, 'other', 'reference')).toBe('Newsletter campaigns');
      expect(cell(MSG, 'other', 'override')).toBe('Kampanie');
      expect(cell(MSG, 'other', 'revision')).toBe('1');
      expect(cell(WITH_KEY, 'other', 'placeholders')).toBe('{key}');
      expect(rows.filter((r) => r[2] === GROUP).map((r) => r[3])).toEqual(['one', 'few', 'many', 'other']);
    });

    it('refuses a language that is not enabled, as the list does', async () => {
      const res = await request('GET', `${BASE}/export.csv?languages=xx`, READER);
      expect([res.status, res.json().error.code]).toEqual([422, 'TRANSLATION_LANGUAGE_DISABLED']);
    });
  });

  describe('import', () => {
    it('a dry run reports every finding per row and writes nothing', async () => {
      await clear();
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=true`,
        WRITER,
        file([
          { key: MSG, form: 'other', override: 'Kampanie mailowe' },
          { key: WITH_KEY, form: 'other', override: 'Klucz {secret} jest zajęty' },
          { key: 'no.such.key', form: 'other', override: 'x' },
        ]),
      );
      expect(res.status, res.text).toBe(200);
      const report = ImportTranslationsResponseSchema.parse(res.json()).data;
      expect(report).toMatchObject({ dryRun: true, applied: false, rowsRead: 3, overridesChanged: 1, rowsWithErrors: 2 });
      expect(report.findings.map((f) => [f.row, f.code])).toEqual(
        expect.arrayContaining([
          [3, 'PLACEHOLDER_UNKNOWN'],
          [4, 'KEY_UNKNOWN'],
        ]),
      );
      expect(await overrides()).toEqual([]);
    });

    it('a real run with any error answers 422 and writes nothing, not even the valid rows', async () => {
      await clear();
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=false`,
        WRITER,
        file([
          { key: MSG, form: 'other', override: 'Kampanie mailowe' },
          { key: 'no.such.key', form: 'other', override: 'x' },
        ]),
      );
      expect([res.status, res.json().error.code]).toEqual([422, 'TRANSLATION_OVERRIDE_INVALID']);
      expect(res.json().error.details.findings).toEqual([expect.objectContaining({ row: 3, code: 'KEY_UNKNOWN' })]);
      expect(await overrides()).toEqual([]);
    });

    it('a clean real run writes one audited .imported Command per changed override, in one batch', async () => {
      await clear();
      await save(MSG2, { other: 'Tagi' });
      const before = (await overrides())[0]!;
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=false`,
        WRITER,
        `﻿${file([
          { key: MSG, form: 'other', override: 'Kampanie mailowe' },
          { key: MSG2, form: 'other', override: 'Tagi i pola', revision: String(before.revision) },
          { key: GROUP, form: 'one', override: '{count} odbiorca' },
          { key: GROUP, form: 'few', override: '{count} odbiorców' },
          { key: GROUP, form: 'many', override: '{count} odbiorców' },
          { key: GROUP, form: 'other', override: '{count} odbiorcy' },
          { key: GROUP, form: 'other', override: '{count} odbiorcy', channel: channelId },
          { key: GROUP, form: 'one', override: '{count} odbiorca', channel: channelId },
          { key: GROUP, form: 'few', override: '{count} odbiorców', channel: channelId },
          { key: GROUP, form: 'many', override: '{count} odbiorców', channel: channelId },
        ])}`,
      );
      expect(res.status, res.text).toBe(200);
      expect(ImportTranslationsResponseSchema.parse(res.json()).data).toMatchObject({
        dryRun: false,
        applied: true,
        overridesChanged: 4,
        overridesUnchanged: 0,
        findings: [],
      });

      const rows = await overrides();
      expect(rows.map((row) => [row.key, row.sales_channel_id, row.revision])).toEqual(
        expect.arrayContaining([
          [MSG, null, 1],
          [MSG2, null, before.revision + 1],
          [GROUP, null, 1],
          [GROUP, channelId, 1],
        ]),
      );
      expect(rows.find((row) => row.key === GROUP && row.sales_channel_id === null)!.forms).toEqual({
        one: '{count} odbiorca',
        few: '{count} odbiorców',
        many: '{count} odbiorców',
        other: '{count} odbiorcy',
      });

      const importIds = new Set<string>();
      for (const row of rows) {
        const audit = await auditOf(row.id);
        const imported = audit.filter((entry) => entry.action === 'i18n.translation_override.imported');
        expect(imported, row.key).toHaveLength(1);
        expect(imported[0]!.actor_admin_user_id).toBe(writerId);
        expect(imported[0]!.state_after).toMatchObject({ namespace: NS, key: row.key, forms: row.forms });
        importIds.add(String(imported[0]!.state_after!['importId']));
      }
      expect(importIds.size).toBe(1);
      const updated = (await auditOf(before.id)).at(-1)!;
      expect(updated.state_before).toMatchObject({ forms: { other: 'Tagi' } });
      expect(updated.state_after!['changedFields']).toEqual(expect.arrayContaining(['forms']));

      const bundle = await h.app.inject({ method: 'GET', url: '/api/v1/admin/i18n/bundles?language=pl', cookies: { b2b_session: WRITER } });
      expect(bundle.json().data.bundles[NS][MSG]).toBe('Kampanie mailowe');
    });

    it('an export imported unchanged writes nothing', async () => {
      const exported = await request('GET', `${BASE}/export.csv?languages=pl&namespace=${NS}&filter=overridden`, READER);
      const before = await overrides();
      const res = await request('POST', `${BASE}/import?dryRun=false`, WRITER, exported.text);
      expect(res.status, res.text).toBe(200);
      expect(res.json().data).toMatchObject({ overridesChanged: 0, findings: [] });
      expect(await overrides()).toEqual(before);
    });

    it('answers a stale revision as a finding on its row', async () => {
      const stored = (await overrides()).find((row) => row.key === MSG2)!;
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=true`,
        WRITER,
        file([{ key: MSG2, form: 'other', override: 'Inne', revision: String(stored.revision - 1) }]),
      );
      expect(res.json().data.findings).toEqual([expect.objectContaining({ row: 2, code: 'VERSION_CONFLICT' })]);
    });

    it('round-trips a text a spreadsheet would read as a formula', async () => {
      await clear();
      const res = await request('POST', `${BASE}/import?dryRun=false`, WRITER, file([{ key: MSG, form: 'other', override: "'-Kampanie" }]));
      expect(res.status, res.text).toBe(200);
      expect((await overrides())[0]!.forms).toEqual({ other: '-Kampanie' });
      const exported = await request('GET', `${BASE}/export.csv?languages=pl&namespace=${NS}&filter=overridden`, READER);
      const row = parseCsv(exported.text).find((cells) => cells[2] === MSG)!;
      expect(row[TRANSLATION_CSV_COLUMNS.indexOf('override')]).toBe("'-Kampanie");
    });

    it('accepts the file as a JSON string, as the admin sends it', async () => {
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=true`,
        WRITER,
        JSON.stringify(file([{ key: MSG2, form: 'other', override: 'Tagi' }])),
        'application/json',
      );
      expect(res.status, res.text).toBe(200);
      expect(res.json().data.rowsRead).toBe(1);
    });

    it('refuses a file over 5 MB with 413', async () => {
      const big = `${TRANSLATION_CSV_COLUMNS.join(',')}\n${'x'.repeat(TRANSLATION_CSV_MAX_BYTES + 1)}`;
      const res = await request('POST', `${BASE}/import?dryRun=true`, WRITER, big);
      expect(res.status).toBe(413);
    });

    it('refuses a file without the required columns with 400', async () => {
      const res = await request('POST', `${BASE}/import?dryRun=true`, WRITER, 'surface,namespace\nplatform,newsletter\n');
      expect([res.status, res.json().error.details.code]).toEqual([400, 'csv_columns_missing']);
    });
  });

  describe('review fixes (#2456)', () => {
    async function revision(): Promise<number> {
      const rows = (await h.em().execute(`select "value" from "translation_override_revision" where "id" = 1`)) as Array<{ value: string | number }>;
      return Number(rows[0]!.value);
    }

    it('moves the global override revision once for an import of many overrides', async () => {
      await clear();
      const before = await revision();
      const res = await request(
        'POST',
        `${BASE}/import?dryRun=false`,
        WRITER,
        file([
          { key: MSG, form: 'other', override: 'Kampanie' },
          { key: MSG2, form: 'other', override: 'Tagi' },
          { key: MSG2, form: 'other', override: 'Tagi B2B', channel: channelId },
          { key: GROUP, form: 'one', override: '{count} odbiorca' },
          { key: GROUP, form: 'few', override: '{count} odbiorców' },
          { key: GROUP, form: 'many', override: '{count} odbiorców' },
          { key: GROUP, form: 'other', override: '{count} odbiorcy' },
        ]),
      );
      expect(res.status, res.text).toBe(200);
      expect(res.json().data.overridesChanged).toBe(4);
      expect(await revision()).toBe(before + 1);
      // One audited Command per changed override, as before.
      const entries = (await h.em().execute(
        `select count(*)::int as n from "audit_log_entries" where "action" = 'i18n.translation_override.imported' and "state_after"->>'importId' = (` +
          `select "state_after"->>'importId' from "audit_log_entries" where "action" = 'i18n.translation_override.imported' order by "acted_at" desc limit 1)`,
      )) as Array<{ n: number }>;
      expect(entries[0]!.n).toBe(4);
      await clear();
    });

    it(`refuses more than ${TRANSLATION_CSV_MAX_ROWS} rows with an override with 413`, async () => {
      const many = Array.from({ length: TRANSLATION_CSV_MAX_ROWS + 1 }, (_, i) => ({ key: `k.${i}`, form: 'other', override: 'x' }));
      const res = await request('POST', `${BASE}/import?dryRun=true`, WRITER, file(many));
      expect([res.status, res.json().error.details]).toEqual([413, { code: 'csv_too_many_rows', maxRows: TRANSLATION_CSV_MAX_ROWS }]);
    });

    it('refuses a file saved as Windows-1250, and writes nothing', async () => {
      await clear();
      const header = Buffer.from(`${TRANSLATION_CSV_COLUMNS.join(',')}\r\n`, 'utf8');
      // "Zamówienie" in Windows-1250: "ó" is the single byte 0xF3, which is not UTF-8.
      const line = Buffer.concat([
        Buffer.from(`platform,${NS},${MSG},other,pl,,,,,Zam`, 'latin1'),
        Buffer.from([0xf3]),
        Buffer.from('wienie,,\r\n', 'latin1'),
      ]);
      const res = await h.app.inject({
        method: 'POST',
        url: `${BASE}/import?dryRun=false`,
        cookies: { b2b_session: WRITER },
        payload: Buffer.concat([header, line]),
        headers: { 'content-type': 'text/csv' },
      });
      expect([res.statusCode, (res.json() as { error: { details: unknown } }).error.details]).toEqual([400, { code: 'csv_encoding' }]);
      expect(await overrides()).toEqual([]);
    });
  });
});
