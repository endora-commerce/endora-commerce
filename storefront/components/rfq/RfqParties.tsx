import type { ReactNode } from 'react';
import type { AddressSnapshot, QuoteRequestParties } from '@endora-commerce/contracts';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';

/**
 * `specs/199-quote-request-parties/` T049 (FR-007) — who the quote is for, on the buyer's quote
 * page: the payer, the branch and the contact person.
 *
 * - The payer is shown only once the reply carries it: the API leaves it out until it is fixed (a
 *   request before its first response), and an empty payer is never shown (FR-007, R3-2).
 * - A payer that is the branch is shown once, as "Branch and payer" (FR-002).
 * - Nothing internal: no payer kind, no contact role or standing (Q7) — names, tax IDs, addresses
 *   and the contact's e-mail only.
 *
 * A Server Component, so the block is in the page's first HTML; colours come from the semantic
 * tokens only (`--surface`, `--line`, `.muted`).
 */
export interface RfqPartiesProps {
  parties: Pick<QuoteRequestParties, 'branch' | 'payer' | 'contact'> | undefined;
  locale: string;
}

function addressLine(address: AddressSnapshot | null | undefined): string | null {
  if (!address) return null;
  const city = [address.postalCode, address.city].filter((part) => part.trim() !== '').join(' ');
  const parts = [address.street, city, address.country].filter((part) => part.trim() !== '');
  return parts.length > 0 ? parts.join(', ') : null;
}

function Organization(props: {
  name: string;
  taxId: string | null;
  address: AddressSnapshot | null;
  locale: string;
}): ReactNode {
  const t = tForLocale(props.locale);
  const address = addressLine(props.address);
  return (
    <>
      <div style={{ fontWeight: 600 }}>{props.name}</div>
      {props.taxId ? <div className="muted">{format(t('account.quoteRequest.parties.taxId'), { taxId: props.taxId })}</div> : null}
      {address !== null ? <div className="muted">{address}</div> : null}
    </>
  );
}

export function RfqParties({ parties, locale }: RfqPartiesProps): ReactNode {
  if (!parties) return null;
  const t = tForLocale(locale);
  const { branch, contact } = parties;
  const payer = parties.payer ?? null;
  const payerIsBranch = payer !== null && payer.organizationId === branch.organizationId;
  const contactName = contact.name !== null && contact.name.trim() !== '' ? contact.name : null;
  const cell = { padding: '12px 16px', minWidth: 200, flex: '1 1 200px' } as const;

  return (
    <section
      aria-labelledby="rfq-parties-heading"
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--line)',
        borderRadius: 'var(--r-lg)',
        marginBottom: 18,
        fontSize: 13,
      }}
    >
      {/*
        Visually hidden: the three labels below say what the block holds, as the admin's parties
        card does with no title of its own. Named "Quote parties", not "Customer", since it holds
        the payer too (owner manual test 2026-12-04, item 6).
      */}
      <h2 id="rfq-parties-heading" className="sr-only">
        {t('account.quoteRequest.parties.heading')}
      </h2>
      <dl style={{ display: 'flex', flexWrap: 'wrap', margin: 0 }}>
        {payer !== null && !payerIsBranch ? (
          <div style={cell}>
            <dt className="muted">{t('account.quoteRequest.parties.payer')}</dt>
            <dd style={{ margin: 0 }}>
              <Organization name={payer.name} taxId={payer.taxId} address={payer.address} locale={locale} />
            </dd>
          </div>
        ) : null}
        <div style={cell}>
          <dt className="muted">
            {payerIsBranch ? t('account.quoteRequest.parties.branchAndPayer') : t('account.quoteRequest.parties.branch')}
          </dt>
          <dd style={{ margin: 0 }}>
            <Organization name={branch.name} taxId={branch.taxId} address={branch.address} locale={locale} />
          </dd>
        </div>
        <div style={cell}>
          <dt className="muted">{t('account.quoteRequest.parties.contact')}</dt>
          <dd style={{ margin: 0 }}>
            {contactName !== null ? <div style={{ fontWeight: 600 }}>{contactName}</div> : null}
            <div className={contactName !== null ? 'muted' : undefined}>{contact.email}</div>
          </dd>
        </div>
      </dl>
    </section>
  );
}
