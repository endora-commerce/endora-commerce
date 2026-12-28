import { describe, expect, it } from 'vitest';
import type { ProformaMissingData } from '@endora-commerce/contracts';
import { createProformaOnOrderNotice } from './proforma-on-order.js';
import { SellerSettingsResolver, type SettingsReader } from './seller-settings.js';

const COMPANY = { legalName: 'Example', addressLine1: 'Street 1', postalCode: '00-001', city: 'City', country: 'PL', bankAccount: '00 1' };
const resolver = (taxId: string, company: Record<string, unknown>) =>
  new SellerSettingsResolver({
    get: async (code: string) => (code.endsWith('tax_id') ? taxId : company),
  } as SettingsReader);

describe('what a proforma the shop issues by itself lacks (#3448)', () => {
  it.each<[string, string, Record<string, unknown>, ProformaMissingData[]]>([
    ['nothing', '123', COMPANY, []],
    ['no VAT number', '', COMPANY, ['tax_id']],
    ['a VAT number that is too long', '1'.repeat(33), COMPANY, ['tax_id']],
    ['no legal name', '123', { ...COMPANY, legalName: '' }, ['company_data']],
    ['a country that is no code', '123', { ...COMPANY, country: 'Poland' }, ['company_data']],
    ['no account', '123', { ...COMPANY, bankAccount: '' }, ['bank_account']],
  ])('%s, and issuing by hand refuses exactly the seller data it names', async (_name, taxId, company, missing) => {
    const seller = resolver(taxId, company);
    expect(await seller.missingForProforma('c')).toEqual(missing);
    const refused = missing.some((item) => item !== 'bank_account');
    if (refused) await expect(seller.resolve('c')).rejects.toMatchObject({ code: 'INVOICE_SELLER_DATA_MISSING' });
    else await expect(seller.resolve('c')).resolves.toMatchObject({ taxId });
  });

  it('names the first channel that lacks something, in the reader’s language', async () => {
    const notice = createProformaOnOrderNotice({
      channels: async (language) => [
        { id: 'a', name: 'Fine' },
        { id: 'b', name: language === 'pl' ? 'Hurt' : 'Wholesale' },
      ],
      missingIn: async (id) => (id === 'b' ? ['bank_account'] : []),
    });
    const input = { code: 'invoices.proforma.issue_on_order', ownerModuleId: 'invoices', value: true };
    expect(await notice.notice({ ...input, language: 'pl' })).toMatchObject({ code: 'bank_account_missing', params: { channel: 'Hurt' } });
    expect((await notice.notice(input))!.message).toContain('Wholesale');
  });
});
