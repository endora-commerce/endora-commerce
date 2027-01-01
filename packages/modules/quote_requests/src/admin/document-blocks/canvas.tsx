import type { CSSProperties, ReactElement } from 'react';
import type { ComponentConfig, Config } from '@puckeditor/core';
import type { QuoteRequestDocumentData } from '@endora-commerce/contracts';
import { useTranslationIn } from '@endora-commerce/admin-kit/i18n';
import { useBlockRenderEnvironment, useDocumentSample } from '@endora-commerce/page-builder-core/contributions';
// The PDF's built-in table and its bundle keys, from the module's neutral
// `src/document/` layer, so the canvas falls back to the very words the PDF does.
import { quoteBuiltInText, quoteDocumentTextKey } from '../../document/texts.js';

/**
 * The canvas half of the four quote document blocks
 * (`specs/153-quote-request-pdf-template/contracts/quote-request-document.md` §2).
 *
 * Each draws over the quote **sample the server serves** for the edited type
 * (`useDocumentSample`) — the data *Preview PDF* renders. The PDF is drawn by
 * the module's backend blocks; these approximate it. A label the template
 * leaves empty prints in the document's language, and is drawn here in the
 * edited tree's language from the same bundle key (issue #2582).
 */

type Props = Record<string, unknown>;

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const flag = (v: unknown, fallback: boolean): boolean =>
  v === true || v === 'true' ? true : v === false || v === 'false' ? false : fallback;
const align = (v: unknown): CSSProperties['textAlign'] => (v === 'center' || v === 'right' ? v : 'left');
const note: CSSProperties = { color: '#475569', fontSize: 11 };
const heading: CSSProperties = { fontWeight: 700, marginBottom: 2 };

/**
 * A default label in the edited tree's language, by its path in the PDF's texts
 * (`header.title`). The tree's language is the render environment the
 * document-template editor provides around its canvas
 * (`useBlockRenderEnvironment`), any enabled language; its bundle is read
 * through `useTranslationIn`, key for key as the PDF reads it
 * (`quoteDocumentTextKey`). Until that bundle answers — and for good when it
 * cannot be read — the built-in English/Polish wording of the tree's language
 * is drawn, which is the PDF's own last answer, never the administrator's
 * language.
 */
function useTreeLabels(): (path: string) => string {
  const { language: treeLanguage } = useBlockRenderEnvironment();
  const inTree = useTranslationIn('quote_requests', treeLanguage);
  const tree = treeLanguage || 'en-US';
  return (path) => {
    const builtIn = quoteBuiltInText(path, tree);
    if (!inTree.ready) return builtIn;
    const key = quoteDocumentTextKey(path);
    const text = inTree(key);
    return text === `quote_requests.${key}` ? builtIn : text;
  };
}

function useDate(): (iso: string | null) => string {
  const { language } = useBlockRenderEnvironment();
  return (iso) => {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat(language || 'en-US', { dateStyle: 'long' }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };
}

function Header(props: Props): ReactElement {
  const t = useTreeLabels();
  const sample = useDocumentSample<QuoteRequestDocumentData>();
  const date = useDate();
  const label = (key: string, fallbackPath: string): string => str(props[key], t(fallbackPath));
  const line = (text: string, value: string) => (value ? <div style={note}>{text.trim() ? `${text} ${value}` : value}</div> : null);
  return (
    <div style={{ textAlign: align(props['align']), marginBottom: num(props['marginBottom'], 12) }}>
      <div style={{ fontSize: num(props['titleSize'], 18) + 2, fontWeight: 700 }}>{label('title', 'header.title')}</div>
      {flag(props['showNumber'], true) ? line(label('numberLabel', 'header.number'), sample?.quote.businessId ?? '') : null}
      {flag(props['showIssueDate'], true) ? line(label('issueDateLabel', 'header.issueDate'), date(sample?.generatedAt ?? null)) : null}
      {flag(props['showValidUntil'], true) ? line(label('validUntilLabel', 'header.validUntil'), date(sample?.quote.expiresAt ?? null)) : null}
      {flag(props['showRevision'], true) && (sample?.quote.revisionNumber ?? 0) > 0
        ? line(label('revisionLabel', 'header.revision'), String(sample?.quote.revisionNumber))
        : null}
    </div>
  );
}

function Parties(props: Props): ReactElement {
  const t = useTreeLabels();
  const sample = useDocumentSample<QuoteRequestDocumentData>();
  const buyer = sample?.buyer;
  const sections: { title: string; lines: (string | null | undefined)[] }[] = [];
  const taxIdLabel = str(props['taxIdLabel'], t('parties.taxId'));
  // `specs/199-quote-request-parties/` T047 — the payer first, as the PDF prints it (T035): left out
  // when it is the buyer (printed once, FR-002) or when the quote has no payer to print yet.
  const payer = sample?.payer ?? null;
  if (flag(props['showPayer'], true) && payer && !payer.sameAsBuyer) {
    sections.push({
      title: str(props['payerHeading'], t('parties.payer')),
      lines: [
        payer.organizationName,
        flag(props['showTaxId'], true) && payer.taxId ? `${taxIdLabel} ${payer.taxId}` : null,
        ...(flag(props['showAddress'], true) && payer.address
          ? [payer.address.line1, payer.address.line2, `${payer.address.postalCode} ${payer.address.city}`, payer.address.country]
          : []),
      ],
    });
  }
  if (buyer) {
    sections.push({
      title: str(props['buyerHeading'], t('parties.buyer')),
      lines: [
        buyer.organizationName,
        flag(props['showLegalName'], true) && buyer.legalName !== buyer.organizationName ? buyer.legalName : null,
        flag(props['showTaxId'], true) && buyer.taxId ? `${taxIdLabel} ${buyer.taxId}` : null,
        ...(flag(props['showAddress'], true) && buyer.address
          ? [buyer.address.line1, buyer.address.line2, `${buyer.address.postalCode} ${buyer.address.city}`, buyer.address.country]
          : []),
      ],
    });
    if (flag(props['showCustomer'], true)) {
      sections.push({ title: str(props['customerHeading'], t('parties.customer')), lines: [buyer.customerName, buyer.customerEmail] });
    }
  }
  if (flag(props['showSalesRep'], true) && sample?.salesRep) {
    sections.push({ title: str(props['salesRepHeading'], t('parties.salesRep')), lines: [sample.salesRep.name, sample.salesRep.email] });
  }
  const stacked = props['layout'] === 'stacked';
  return (
    <div style={{ display: stacked ? 'block' : 'flex', gap: 16, marginBottom: num(props['marginBottom'], 12), fontSize: 12 }}>
      {sections.map((section, i) => (
        <div key={i} style={{ flex: 1, marginBottom: stacked ? 6 : 0 }}>
          {section.title.trim() ? <div style={heading}>{section.title}</div> : null}
          {section.lines.filter((line): line is string => typeof line === 'string' && line.trim() !== '').map((line, j) => (
            <div key={j}>{line}</div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Notes(props: Props): ReactElement | null {
  const t = useTreeLabels();
  const sample = useDocumentSample<QuoteRequestDocumentData>();
  const text = (sample?.quote.headerNote ?? '').trim();
  if (text === '' && !flag(props['showWhenEmpty'], false)) return <div style={{ ...note, fontStyle: 'italic' }}>—</div>;
  const label = str(props['label'], t('notes'));
  return (
    <div style={{ marginBottom: num(props['marginBottom'], 12), fontSize: 12 }}>
      {label.trim() ? <div style={heading}>{label}</div> : null}
      <div style={{ fontStyle: flag(props['italics'], false) ? 'italic' : 'normal' }}>{text}</div>
    </div>
  );
}

function Details(props: Props): ReactElement {
  const t = useTreeLabels();
  const sample = useDocumentSample<QuoteRequestDocumentData>();
  const details = sample?.details ?? [];
  const title = str(props['heading'], t('details'));
  return (
    <div style={{ marginBottom: num(props['marginBottom'], 12), fontSize: 12 }}>
      {title.trim() ? <div style={heading}>{title}</div> : null}
      {props['layout'] === 'list' ? (
        details.map((d, i) => <div key={i}>{`${d.label}: ${d.value}`}</div>)
      ) : (
        <table style={{ borderCollapse: 'collapse' }}>
          <tbody>
            {details.map((d, i) => (
              <tr key={i}>
                <th scope="row" style={{ textAlign: 'left', paddingRight: 8 }}>
                  {d.label}
                </th>
                <td>{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export const quoteDocumentCanvas: Config = {
  components: {
    'quote_requests.QuoteHeader': { render: Header } as ComponentConfig,
    'quote_requests.QuoteParties': { render: Parties } as ComponentConfig,
    'quote_requests.QuoteNotes': { render: Notes } as ComponentConfig,
    'quote_requests.QuoteDetails': { render: Details } as ComponentConfig,
  },
};
