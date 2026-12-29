import { z } from 'zod';
import { HttpError } from '@endora-commerce/platform/http';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  sellerCompanyDataSchema,
  type ProformaMissingData,
  type SellerCompanyData,
} from '@endora-commerce/contracts';
import { INVOICES_SETTING_CODES } from '../../manifest.js';

/**
 * The slice of `SettingsService` this module reads through.
 *
 * `salesChannelId` is `string | null`, matching the service (D-41): `null` is a
 * platform-wide read, and it is the only honest thing to pass for an invoice
 * whose order carries no channel. The narrower `string` this used to declare is
 * what pushed `invoices` into the `''` sentinel (issue #103).
 */
export interface SettingsReader {
  get<T>(code: string, salesChannelId: string | null, schema: z.ZodType<T>): Promise<T>;
}

/**
 * Resolves the seller (own company) data + VAT/NIP from settings for a sales
 * channel and merges them. Throws an actionable 422 when the minimum required
 * fields are missing so issuance never produces an invalid document (FR-006).
 */
export class SellerSettingsResolver {
  constructor(private readonly settings: SettingsReader) {}

  /**
   * The seller's account in a sales channel, for a buyer who pays by transfer (issue #3291);
   * `null` when none is filled in. Unlike {@link resolve} it asks for no VAT number and no
   * company data: a shop that issues no invoices may still take transfers.
   */
  async resolveBankAccount(
    salesChannelId: string,
  ): Promise<Pick<SellerCompanyData, 'bankName' | 'bankAccount' | 'swift'> | null> {
    const raw = await this.settings.get(
      INVOICES_SETTING_CODES.SELLER_COMPANY_DATA,
      salesChannelId,
      z.record(z.string(), z.unknown()),
    );
    const text = (key: string): string => (typeof raw[key] === 'string' ? raw[key].trim() : '');
    const bankAccount = text('bankAccount');
    return bankAccount ? { bankName: text('bankName'), bankAccount, swift: text('swift') } : null;
  }

  /**
   * What a proforma the shop issues by itself still needs in a sales channel (issue #3448): what
   * {@link resolve} refuses without, and the account the buyer is asked to pay to. A setting that
   * cannot be read throws, so that it is not taken for one left empty.
   */
  async missingForProforma(salesChannelId: string): Promise<ProformaMissingData[]> {
    const raw = await this.settings.get(
      INVOICES_SETTING_CODES.SELLER_COMPANY_DATA,
      salesChannelId,
      z.record(z.string(), z.unknown()),
    );
    const taxId = await this.settings.get(INVOICES_SETTING_CODES.SELLER_TAX_ID, salesChannelId, z.string());
    const missing: ProformaMissingData[] = [...readSeller(raw, taxId).missing];
    if (!(await this.resolveBankAccount(salesChannelId))) missing.push('bank_account');
    return missing;
  }

  async resolve(salesChannelId: string): Promise<SellerCompanyData> {
    let taxId = '';
    let raw: unknown = {};
    try {
      taxId = await this.settings.get(INVOICES_SETTING_CODES.SELLER_TAX_ID, salesChannelId, z.string());
    } catch {
      taxId = '';
    }
    try {
      raw = await this.settings.get(
        INVOICES_SETTING_CODES.SELLER_COMPANY_DATA,
        salesChannelId,
        z.record(z.string(), z.unknown()),
      );
    } catch {
      raw = {};
    }

    const { seller, fields } = readSeller(raw as Record<string, unknown>, taxId);
    if (!seller) {
      throw new HttpError(
        422,
        ERROR_CODES.INVOICE_SELLER_DATA_MISSING,
        'Seller VAT/NIP and company data must be configured before issuing invoices.',
        // One missing field is named (`errors.INVOICE_SELLER_DATA_MISSING.<field>`); more than
        // one is the form left to fill in, and the general sentence says so (issue #3838).
        {
          setting: 'invoices.seller.company_data',
          fields: [...fields],
          ...(fields.length === 1 ? { code: snakeCase(fields[0]!) } : {}),
        },
      );
    }
    return seller;
  }
}

/** `legalName` as the token `legal_name`. */
const snakeCase = (field: string): string => field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** The one rule for whether the seller may issue a document: the data, or what stands in the way. */
function readSeller(
  raw: Record<string, unknown>,
  taxIdSetting: string,
): { seller: SellerCompanyData | null; missing: ReadonlyArray<'tax_id' | 'company_data'>; fields: readonly string[] } {
  const taxId = taxIdSetting || raw['taxId'];
  const parsed = sellerCompanyDataSchema.safeParse({ ...raw, taxId });
  const refused = parsed.success ? [] : parsed.error.issues.map((issue) => issue.path[0]);
  const missing: Array<'tax_id' | 'company_data'> = [];
  if (!taxId || refused.includes('taxId')) missing.push('tax_id');
  if (!raw['legalName'] || refused.some((field) => field !== 'taxId')) missing.push('company_data');
  const fields = [
    ...(missing.includes('tax_id') ? ['taxId'] : []),
    ...(raw['legalName'] ? [] : ['legalName']),
    ...refused.map(String).filter((field) => field !== 'taxId' && field !== 'legalName'),
  ];
  return { seller: parsed.success && missing.length === 0 ? parsed.data : null, missing, fields };
}
