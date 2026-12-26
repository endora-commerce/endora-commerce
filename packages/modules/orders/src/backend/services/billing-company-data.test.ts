import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { assertBillingTaxId, billingCompanyData } from './order-service.js';

/**
 * Issue #759 — a personal (B2C) Organization is not a company: neither its
 * placeholder tax id nor the person's name may become an order's company data.
 */
const personal = {
  isPersonal: true,
  name: 'Jan Kowalski',
  legalName: null,
  taxId: '79963f233e3843bd84e144a8fcdd37f8',
};
const company = { isPersonal: false, name: 'Acme', legalName: 'Acme Sp. z o.o.', taxId: '5260250274' };

describe('billingCompanyData (#759)', () => {
  it('gives a personal Organization without typed data no company name and no tax id', () => {
    expect(billingCompanyData(personal, {})).toEqual({});
    expect(billingCompanyData(personal, { billingCompanyName: '  ', billingTaxId: '' })).toEqual({});
  });

  // `specs/177-tax-id-scope/` T021 (X1) — since 177 a personal Organization has no tax ID at all.
  it('gives a personal Organization whose taxId is null no company data', () => {
    expect(billingCompanyData({ ...personal, taxId: null }, {})).toEqual({});
  });

  it('gives a company Organization without a tax ID its name and no taxId key', () => {
    expect(billingCompanyData({ ...company, taxId: null }, {})).toEqual({ companyName: 'Acme Sp. z o.o.' });
  });

  it('keeps what a personal buyer typed', () => {
    expect(
      billingCompanyData(personal, { billingCompanyName: ' Kowalski Usługi ', billingTaxId: '7740001454' }),
    ).toEqual({ companyName: 'Kowalski Usługi', taxId: '7740001454' });
  });

  it("defaults a company Organization to its legal name, then its name, and its tax id", () => {
    expect(billingCompanyData(company, {})).toEqual({ companyName: 'Acme Sp. z o.o.', taxId: '5260250274' });
    expect(billingCompanyData({ ...company, legalName: null }, {})).toEqual({
      companyName: 'Acme',
      taxId: '5260250274',
    });
  });

  it("lets a company Organization's buyer override either default", () => {
    expect(billingCompanyData(company, { billingCompanyName: 'Acme Oddział', billingTaxId: '1132853869' })).toEqual({
      companyName: 'Acme Oddział',
      taxId: '1132853869',
    });
  });
});

describe('billingCompanyData with a related payer (`specs/182-related-payers/` FR-061, FR-067)', () => {
  const payer = { name: 'Payer SA', taxId: 'PL1234567890' };

  it('takes the company name and tax id from the payer snapshot', () => {
    expect(billingCompanyData(company, {}, payer)).toEqual({ companyName: 'Payer SA', taxId: 'PL1234567890' });
  });

  it('never consults the override, even one the schema would have refused', () => {
    expect(billingCompanyData(company, { billingCompanyName: 'Other', billingTaxId: '7740001454' }, payer)).toEqual({
      companyName: 'Payer SA',
      taxId: 'PL1234567890',
    });
  });

  it('a payer is a company even when the buyer is personal', () => {
    expect(billingCompanyData(personal, {}, payer)).toEqual({ companyName: 'Payer SA', taxId: 'PL1234567890' });
  });
});

/**
 * Issue #3292 — a Polish tax id typed at checkout with a wrong check digit is refused before the order
 * is placed: `422 ORDER_BILLING_TAX_ID_INVALID` on `billingTaxId`. The stored id the storefront
 * pre-fills and re-sends is never checked, nor is a payer's. Synthetic ids: `1234567890` fails,
 * `5260000005` passes.
 */
describe('assertBillingTaxId (#3292)', () => {
  const refusal = (run: () => void): unknown => {
    try {
      run();
    } catch (err) {
      return err;
    }
    return null;
  };

  it('refuses a wrong check digit for a Polish billing address, naming the field and what to do', () => {
    expect(refusal(() => assertBillingTaxId(personal, { billingTaxId: '123-456-78-90' }, false, 'PL'))).toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.ORDER_BILLING_TAX_ID_INVALID,
      details: { field: 'billingTaxId', problem: 'tax_id_checksum' },
      message: 'Check the tax ID: the last digit does not match.',
    });
    expect(refusal(() => assertBillingTaxId(company, { billingTaxId: 'PL1234567890' }, false, 'DE'))).not.toBeNull();
  });

  it('accepts a valid one, however it is written', () => {
    expect(() => assertBillingTaxId(personal, { billingTaxId: 'PL 526-000-00-05' }, false, 'PL')).not.toThrow();
  });

  it('never checks the stored id re-sent, however it is written, nor an empty field', () => {
    const wrongStored = { ...company, taxId: 'PL1234567890' };
    expect(() => assertBillingTaxId(wrongStored, { billingTaxId: '123 456 78 90' }, false, 'PL')).not.toThrow();
    expect(() => assertBillingTaxId(wrongStored, { billingTaxId: '' }, false, 'PL')).not.toThrow();
    expect(() => assertBillingTaxId(wrongStored, {}, false, 'PL')).not.toThrow();
  });

  it('never checks with a payer named: the payer’s stored id is the billing one', () => {
    expect(() => assertBillingTaxId(company, { billingTaxId: '1234567890' }, true, 'PL')).not.toThrow();
  });

  it('leaves a foreign id alone, even with a Polish billing address', () => {
    expect(() => assertBillingTaxId(personal, { billingTaxId: 'DE123456789' }, false, 'PL')).not.toThrow();
    expect(() => assertBillingTaxId(personal, { billingTaxId: '1234567890' }, false, 'CZ')).not.toThrow();
  });
});
