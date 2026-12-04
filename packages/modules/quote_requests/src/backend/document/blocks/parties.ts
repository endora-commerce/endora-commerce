import { bool, num, str } from '../props.js';
import { quoteDocumentTexts } from '../texts.js';
import type { QuoteRequestDocumentData } from '@endora-commerce/contracts';
import type { QuoteBlockRenderer } from './types.js';

/**
 * `quote_requests.QuoteParties` — the payer, the buyer organisation (the quote's branch), the
 * contact and the assigned sales representative (`contracts/quote-request-document.md` §2;
 * `specs/199-quote-request-parties/` T035, R3-R9, R3-R10). A section with nothing to say is left
 * out, so an unassigned quote prints no empty representative heading, and a payer that is the
 * buyer prints once, as the buyer (FR-002).
 */
export const quotePartiesBlock: QuoteBlockRenderer = {
  name: 'quote_requests.QuoteParties',
  moduleId: 'quote_requests',
  render({ props, data, language, interpolate }) {
    const texts = quoteDocumentTexts(language).parties;
    const sections: Record<string, unknown>[] = [];
    const section = (heading: string, lines: (string | null | undefined)[]) => {
      const shown = lines.filter((value): value is string => typeof value === 'string' && value.trim() !== '');
      if (shown.length === 0) return;
      const title = interpolate(heading);
      sections.push({
        stack: [
          ...(title.trim() !== '' ? [{ text: title, bold: true, margin: [0, 0, 0, 2] }] : []),
          ...shown.map((text) => ({ text })),
        ],
      });
    };

    const showAddress = bool(props, 'showAddress', true);
    const addressLines = (address: QuoteRequestDocumentData['buyer']['address']) =>
      showAddress && address
        ? [
            address.line1,
            address.line2,
            [address.postalCode, address.city].filter((part) => part && part.trim() !== '').join(' '),
            address.country,
          ]
        : [];
    const buyer = data.buyer;
    const address = addressLines(buyer.address);
    const taxIdLabel = interpolate(str(props, 'taxIdLabel', texts.taxId));
    const payer = data.payer ?? null;
    if (bool(props, 'showPayer', true) && payer && !payer.sameAsBuyer) {
      section(str(props, 'payerHeading', texts.payer), [
        payer.organizationName,
        bool(props, 'showTaxId', true) && payer.taxId ? `${taxIdLabel} ${payer.taxId}`.trim() : null,
        ...addressLines(payer.address),
      ]);
    }
    section(str(props, 'buyerHeading', texts.buyer), [
      buyer.organizationName,
      bool(props, 'showLegalName', true) && buyer.legalName && buyer.legalName !== buyer.organizationName
        ? buyer.legalName
        : null,
      bool(props, 'showTaxId', true) && buyer.taxId ? `${taxIdLabel} ${buyer.taxId}`.trim() : null,
      ...address,
    ]);
    if (bool(props, 'showCustomer', true)) {
      section(str(props, 'customerHeading', texts.customer), [buyer.customerName, buyer.customerEmail]);
    }
    if (bool(props, 'showSalesRep', true) && data.salesRep) {
      section(str(props, 'salesRepHeading', texts.salesRep), [data.salesRep.name, data.salesRep.email]);
    }

    const margin = [0, 0, 0, num(props, 'marginBottom', 12, 0, 144)];
    if (sections.length === 0) return { text: '', margin };
    return str(props, 'layout', 'columns') === 'stacked'
      ? { stack: sections.map((s) => ({ ...s, margin: [0, 0, 0, 6] })), margin }
      : { columns: sections.map((s) => ({ ...s, width: '*' })), columnGap: 16, margin };
  },
};
