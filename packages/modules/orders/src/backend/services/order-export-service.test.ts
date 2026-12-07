import { describe, expect, it } from 'vitest';
import { OrderExportService } from './order-export-service.js';
import type { OrderListService } from './order-list-service.js';

function serviceWith(rows: Array<Record<string, unknown>>): OrderExportService {
  const listService = {
    list: async () => ({ rows, total: rows.length }),
  } as unknown as OrderListService;
  return new OrderExportService(listService);
}

const ROW = {
  businessId: 'ORD-1',
  customerName: 'Ann',
  organizationName: 'Acme',
  status: 'new',
  paymentStatus: 'unpaid',
  total: 12.5,
  currency: 'PLN',
  placedAt: '2026-12-01T10:00:00.000Z',
};

describe('OrderExportService — cells a spreadsheet would read as a formula', () => {
  it('prefixes a name starting with =, +, - or @ with an apostrophe', async () => {
    const { csv } = await serviceWith([
      { ...ROW, customerName: '=HYPERLINK("http://x","y")', organizationName: '@SUM(A1)' },
    ]).exportCsv({});
    const [, line] = csv.split('\r\n');
    expect(line).toBe(`ORD-1,"'=HYPERLINK(""http://x"",""y"")",'@SUM(A1),new,unpaid,12.50,PLN,2026-12-01T10:00:00.000Z`);
  });

  it('writes the total as a number', async () => {
    const { csv } = await serviceWith([ROW]).exportCsv({});
    expect(csv.split('\r\n')[1]).toBe('ORD-1,Ann,Acme,new,unpaid,12.50,PLN,2026-12-01T10:00:00.000Z');
  });
});
