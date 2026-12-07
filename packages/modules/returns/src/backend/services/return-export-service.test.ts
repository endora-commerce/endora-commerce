import { describe, expect, it } from 'vitest';
import { ReturnExportService } from './return-export-service.js';
import type { ReturnListService } from './return-list-service.js';

function serviceWith(rows: Array<Record<string, unknown>>): ReturnExportService {
  const listService = {
    list: async () => ({ rows, total: rows.length }),
  } as unknown as ReturnListService;
  return new ReturnExportService(listService);
}

const ROW = {
  rmaNumber: 'RMA-1',
  reference: '#3F9A21C0',
  kind: 'return',
  orderId: null,
  statusCode: 'submitted',
  totalRefundAmount: '-12.50',
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00.000Z',
  authorizedBy: { adminUserId: 'a', name: '+48 600 100 200' },
  offPlatform: true,
  guest: false,
};

describe('ReturnExportService — cells a spreadsheet would read as a formula', () => {
  it('prefixes a text cell starting with =, +, - or @ with an apostrophe', async () => {
    const { csv } = await serviceWith([{ ...ROW, rmaNumber: '=cmd|x' }]).exportCsv({} as never);
    const cells = csv.split('\r\n')[1]!.split(',');
    expect(cells[0]).toBe(`'=cmd|x`);
    expect(cells[8]).toBe(`'+48 600 100 200`);
  });

  it('writes the refund amount, a numeric column, as a number', async () => {
    const { csv } = await serviceWith([ROW]).exportCsv({} as never);
    expect(csv.split('\r\n')[1]!.split(',')[5]).toBe('-12.50');
  });
});
