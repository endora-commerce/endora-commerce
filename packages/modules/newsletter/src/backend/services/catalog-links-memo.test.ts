import { describe, expect, it, vi } from 'vitest';
import type { EmailCatalogLinkResolver } from '@endora-commerce/email-components/tree/catalog-links';
import { memoisedCatalogLinks } from './catalog-links-memo.js';

const ask = { productIds: ['p1'], categoryIds: ['c1'], salesChannelId: 'ch', language: 'pl-PL' };
const lookup = () => vi.fn<EmailCatalogLinkResolver>(async () => ({ products: new Map(), categories: new Map() }));

describe('memoisedCatalogLinks (issue #3269)', () => {
  it('looks up once for a minute, also for calls made at the same time', async () => {
    const resolve = lookup();
    let time = 0;
    const links = memoisedCatalogLinks(resolve, () => time);
    await Promise.all([links(ask), links(ask)]);
    time = 59_999;
    await links({ ...ask });
    expect(resolve).toHaveBeenCalledTimes(1);
    time = 60_000;
    await links(ask);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('keeps channels, languages and ids apart', async () => {
    const resolve = lookup();
    const links = memoisedCatalogLinks(resolve);
    for (const other of [{}, { salesChannelId: null }, { language: 'en-US' }, { productIds: ['p2'] }, { productIds: [], categoryIds: ['p1', 'c1'] }])
      await links({ ...ask, ...other });
    expect(resolve).toHaveBeenCalledTimes(5);
  });

  it('does not keep a failure', async () => {
    const resolve = lookup().mockRejectedValueOnce(new Error('down'));
    const links = memoisedCatalogLinks(resolve);
    await expect(links(ask)).rejects.toThrow('down');
    await expect(links(ask)).resolves.toBeDefined();
  });

  it('holds a hundred answers and drops the oldest', async () => {
    const resolve = lookup();
    const links = memoisedCatalogLinks(resolve);
    for (let i = 0; i <= 100; i += 1) await links({ ...ask, productIds: [`p${i}`] });
    await links({ ...ask, productIds: ['p100'] });
    expect(resolve).toHaveBeenCalledTimes(101);
    await links({ ...ask, productIds: ['p0'] });
    expect(resolve).toHaveBeenCalledTimes(102);
  });
});
