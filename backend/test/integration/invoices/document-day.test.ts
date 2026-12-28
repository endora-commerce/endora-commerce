import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CorrectiveInvoicePort, DebitNote, DebitNotePort, InvoiceDetail } from '@endora-commerce/contracts';
import { Invoice } from '../../helpers/package-entities.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';

/**
 * Issue #3424 — the issue date, the default sale date, the year and month in the number and the year
 * whose counter gives it are one day: the day in the sales channel's time zone.
 */
describe('invoices — the day of a document (#3424)', () => {
  let h: BackendServerHandle;
  const channels = { pl: '', us: '' };
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  const server = process.env['TZ'];

  beforeAll(async () => {
    h = await setupBackendServer();
    await setSellerSettings(h);
    for (const [name, zone] of [['pl', 'Europe/Warsaw'], ['us', 'America/New_York']] as const) {
      const code = `inv-day-${name}`;
      channels[name] = await ensureSalesChannelId(h.em(), code);
      const set = (key: string, value: unknown) => h.settings.adminService.setValueForSubset(key, [code], value, null, audit);
      await set('sales_channels.time_zone', zone);
      for (const [kind, prefix] of [['invoice', 'FV'], ['proforma', 'PRO'], ['correction', 'KOR'], ['debit_note', 'NK']] as const) {
        await set(`invoices.numbering.${kind}.pattern`, `${prefix}D {seq}/{MM}/{YYYY}/{channel}`);
      }
    }
  });
  afterEach(() => {
    vi.useRealTimers();
    if (server === undefined) delete process.env['TZ'];
    else process.env['TZ'] = server;
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** The clock of the server, and nothing else of its timers. */
  const at = (moment: string): void => void vi.useFakeTimers({ toFake: ['Date'], now: new Date(moment) });

  async function issue(channel: keyof typeof channels, kind = 'invoice'): Promise<InvoiceDetail> {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channels[channel] });
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind } });
    expect(res.statusCode, res.body).toBe(201);
    return read((res.json() as { data: { id: string } }).data.id);
  }
  async function read(id: string): Promise<InvoiceDetail> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: InvoiceDetail }).data;
  }
  /** `[month, year]` of the number. */
  const period = (number: string): string => number.split('/').slice(1, 3).join('/');
  const seq = (number: string): number => Number(/ (\d+)\//.exec(number)![1]);

  it.each([
    ['the turn of a month, winter time', 'pl', '2031-02-28T23:30:00Z', '2031-03-01'],
    ['a minute before it', 'pl', '2031-02-28T22:59:00Z', '2031-02-28'],
    ['the turn of a month, summer time', 'pl', '2031-06-30T22:30:00Z', '2031-07-01'],
    ['a minute before it', 'pl', '2031-06-30T21:59:00Z', '2031-06-30'],
    ['the turn of a month behind UTC', 'us', '2031-07-01T03:30:00Z', '2031-06-30'],
    ['the turn of a year', 'pl', '2031-12-31T23:30:00Z', '2032-01-01'],
    ['a minute before it', 'pl', '2031-12-31T22:59:00Z', '2031-12-31'],
    ['the turn of a year behind UTC', 'us', '2032-01-01T04:30:00Z', '2031-12-31'],
  ] as const)('%s: %s at %s is %s', async (_name, channel, moment, day) => {
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
      process.env['TZ'] = zone;
      at(moment);
      const invoice = await issue(channel);
      expect(invoice, `server in ${zone}`).toMatchObject({ issuedOn: day, saleDate: day, issuedAt: new Date(moment).toISOString() });
      expect(period(invoice.number)).toBe(`${day.slice(5, 7)}/${day.slice(0, 4)}`);
      vi.useRealTimers();
    }
  });

  it('two channels are in different years at one moment, each with its own counter', async () => {
    at('2033-12-31T22:30:00Z');
    const last = await issue('pl');
    at('2033-12-31T23:30:00Z');
    const first = await issue('pl');
    const behind = await issue('us');
    expect([last.issuedOn, first.issuedOn, behind.issuedOn]).toEqual(['2033-12-31', '2034-01-01', '2033-12-31']);
    expect([period(last.number), period(first.number), period(behind.number)]).toEqual(['12/2033', '01/2034', '12/2033']);
    // The new year starts its counter in one channel while the other goes on in the old one.
    expect([seq(last.number), seq(first.number), seq(behind.number)]).toEqual([1, 1, 1]);
    const next = await issue('us');
    expect(seq(next.number)).toBe(2);
  });

  it('a proforma, a correction and a debit note are dated the same way', async () => {
    at('2035-02-28T23:30:00Z');
    const proforma = await issue('pl', 'proforma');
    expect(proforma.issuedOn).toBe('2035-03-01');
    expect(period(proforma.number)).toBe('03/2035');

    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), { salesChannelId: channels.pl });
    const issued = await withSystemScope('test: issue a debit note', () =>
      h.container.resolve<DebitNotePort>('debitNotePort').issueForReturn({
        orderId,
        returnCaseId: randomUUID(),
        rmaNumber: 'RMA-DAY',
        settledOn: '2035-03-01',
        currency: 'PLN',
        lines: [{ orderItemId: itemIds[0], productName: 'Widget', amount: '5.00', reason: 'Scratches' }],
      }),
    );
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/debit-notes/${issued.id}`, cookies: ADMIN_COOKIE });
    expect((res.json() as { data: DebitNote }).data.issuedOn).toBe('2035-03-01');
    expect(period(issued.number)).toBe('03/2035');

    const post = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind: 'invoice' } });
    expect(post.statusCode, post.body).toBe(201);
    at('2035-12-31T23:30:00Z');
    const corrected = await withSystemScope('test: correct the invoice', () =>
      h.container.resolve<CorrectiveInvoicePort>('correctiveInvoicePort').createCorrection({
        orderId,
        lines: [{ orderItemId: itemIds[0], productName: 'Widget', quantity: 1, amount: 5, basis: 'returned_goods' }],
        total: 5,
        currency: 'PLN',
      }),
    );
    if (!corrected.issued) throw new Error(corrected.reason);
    const correction = await read(corrected.invoiceId);
    // Dated today; the sale is the invoice's, and so is the date it names of the invoice.
    expect(correction).toMatchObject({ issuedOn: '2036-01-01', saleDate: '2035-03-01', correctedInvoice: { issuedOn: '2035-03-01' } });
    expect(period(correction.number)).toBe('01/2036');
  });

  it('a document issued before keeps the day it has printed, whatever the zone says now', async () => {
    at('2036-02-28T23:30:00Z');
    const { id, number } = await issue('pl');
    vi.useRealTimers();
    await withSystemScope('test: as before the upgrade', () =>
      h.em().fork().nativeUpdate(Invoice, { id }, { issuedOn: null, saleDate: '2036-02-28' }),
    );
    expect(await read(id)).toMatchObject({ issuedOn: '2036-02-28', saleDate: '2036-02-28', number });
  });

  it('a zone changed between two documents dates the next one, and leaves the first', async () => {
    const setZone = (zone: string) =>
      h.settings.adminService.setValueForSubset('sales_channels.time_zone', ['inv-day-pl'], zone, null, audit);
    at('2038-06-30T23:30:00Z');
    const first = await issue('pl');
    try {
      vi.useRealTimers();
      await setZone('America/New_York');
      at('2038-06-30T23:40:00Z');
      const second = await issue('pl');
      // Issued later and dated a day earlier: what the setting's help warns about.
      expect([first.issuedOn, second.issuedOn]).toEqual(['2038-07-01', '2038-06-30']);
      expect([period(first.number), period(second.number)]).toEqual(['07/2038', '06/2038']);
      expect(seq(second.number)).toBe(seq(first.number) + 1);
      expect(await read(first.id)).toMatchObject({ issuedOn: '2038-07-01', number: first.number });
    } finally {
      vi.useRealTimers();
      await setZone('Europe/Warsaw');
    }
  });

  it('issues nothing, and takes no number, when the zone cannot be read', async () => {
    at('2039-05-10T12:00:00Z');
    const before = await issue('us');
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channels.us });
    const settings = h.container.resolve<{ get: (code: string, ...rest: unknown[]) => Promise<unknown> }>('settingsReadPort');
    const get = settings.get.bind(settings);
    const spy = vi.spyOn(settings, 'get').mockImplementation(async (code, ...rest) => {
      if (code === 'sales_channels.time_zone') throw new Error('test: the database does not answer');
      return get(code, ...rest);
    });
    const post = () =>
      h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind: 'invoice' } });
    try {
      expect((await post()).statusCode).toBe(500);
    } finally {
      spy.mockRestore();
    }
    const again = await post();
    expect(again.statusCode, again.body).toBe(201);
    const issued = await read((again.json() as { data: { id: string } }).data.id);
    expect(seq(issued.number)).toBe(seq(before.number) + 1);
  });

  it('the admin list filters by the day of the document', async () => {
    at('2037-02-28T23:30:00Z');
    const march = await issue('pl');
    vi.useRealTimers();
    const list = async (from: string, to: string): Promise<Array<{ id: string; issuedOn?: string }>> => {
      const query = new URLSearchParams({ 'filter[issuedFrom]': from, 'filter[issuedTo]': to, 'filter[salesChannelId]': channels.pl });
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices?${query}`, cookies: ADMIN_COOKIE });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: Array<{ id: string; issuedOn?: string }> }).data;
    };
    expect(await list('2037-03-01', '2037-03-31')).toMatchObject([{ id: march.id, issuedOn: '2037-03-01' }]);
    expect(await list('2037-02-01', '2037-02-28')).toEqual([]);
    // A document without a stored day is found by the one it has printed.
    await withSystemScope('test: as before the upgrade', () => h.em().fork().nativeUpdate(Invoice, { id: march.id }, { issuedOn: null }));
    expect(await list('2037-02-01', '2037-02-28')).toMatchObject([{ id: march.id, issuedOn: '2037-02-28' }]);
    // Moments still compare the moment of issue.
    expect(await list('2037-02-28T23:00:00Z', '2037-02-28T23:59:59Z')).toHaveLength(1);
    for (const value of ['2037-13-45', '2037-02-30', 'yesterday']) {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices?filter[issuedFrom]=${value}`, cookies: ADMIN_COOKIE });
      expect(res.statusCode, value).toBe(400);
    }
  });
});
