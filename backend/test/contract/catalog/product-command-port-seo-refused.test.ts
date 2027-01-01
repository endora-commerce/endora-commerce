import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductCommandPort, ProductScopedWriteCell } from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Spec 216 (FR-013, SC-004; T033) — the PIM connector path is unchanged by the products file's SEO
 * columns: `catalogProductCommandPort.applyScopedValues` refuses every `seo:<field>` cell
 * `not_supported`, writes no SEO value, and applies the cell's neighbours.
 */
describe('216 — applyScopedValues still refuses SEO cells (T033)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let port: CatalogProductCommandPort;
  let channel: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    port = h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');
    channel = await fx.channel(['pl-PL']);
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('answers not_supported per SEO cell, writes no SEO row and applies the name cell', async () => {
    const id = await fx.product({ channels: [channel] });
    const cells: ProductScopedWriteCell[] = [
      { scope: { level: 'global' }, field: 'seo:title', op: { op: 'set', value: 'PIM title' } },
      { scope: { level: 'channel', channelId: channel }, field: 'name', op: { op: 'set', value: 'PIM name' } },
      { scope: { level: 'channel_language', channelId: channel, languageCode: 'pl-PL' }, field: 'seo:description', op: { op: 'set', value: 'PIM' } },
    ];
    const result = await withSystemScopeActingFor(TEST_ADMIN_ID, '216 T033', () => port.applyScopedValues(id, { cells }, { source: 'pim_connector' }));
    expect(result.refused.map(({ index, code }) => ({ index, code }))).toEqual([
      { index: 0, code: 'not_supported' },
      { index: 2, code: 'not_supported' },
    ]);
    expect(result.applied).toBe(1);
    expect(await fx.sql(`select id from seo_meta_overrides where entity_type = 'product' and entity_id = ?`, [id])).toEqual([]);
  });
});
