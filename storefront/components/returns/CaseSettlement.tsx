import type { ReactNode } from 'react';
import type { ResolutionType } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import type { tForLocale } from '../../lib/i18n/messages';

type T = ReturnType<typeof tForLocale>;

/** What the settlement withheld on one line; `reason` is ready to print, `null` when none is given. */
export interface WithheldLine {
  readonly key: string;
  readonly productName: string;
  readonly kind: 'fee' | 'damages';
  readonly amount: string;
  readonly reason: string | null;
}

/** A document of the return: without an `href` the reader may not open it, and it is only named. */
export interface SettlementDocument {
  readonly key: string;
  readonly label: string;
  readonly href: string | null;
}

/**
 * How a case was settled (issue #3284), as its buyer reads it: the account's case page and a
 * guest's tracking page. An amount never says that a transfer was made, and the shop's internal
 * note is not in either page's data.
 */
export function CaseSettlement({
  resolution,
  amount,
  debt,
  withheld = [],
  documents = [],
  t,
}: {
  resolution: ResolutionType;
  /** The refund or the credit; a guest's complaint has none. */
  amount?: string;
  /** What lowered a debt on a credit limit, said instead of `amount` (issue #3395). */
  debt?: string | null;
  withheld?: readonly WithheldLine[];
  documents?: readonly SettlementDocument[];
  t: T;
}): ReactNode {
  return (
    <section className="b2b-stacked__card">
      <h2>{t('returns.settlement.heading')}</h2>
      <p>{debt ?? format(t(`returns.settlement.${resolution}`), { amount: amount ?? '' })}</p>
      {withheld.length > 0 ? (
        <>
          <h3>{t('returns.settlement.withheld')}</h3>
          <ul>
            {withheld.map((line) => (
              <li key={line.key}>
                {format(t(`returns.settlement.withheld.${line.kind}`), { product: line.productName, amount: line.amount })}
                {line.reason ? ` ${format(t('returns.settlement.withheld.reason'), { reason: line.reason })}` : ''}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {documents.length > 0 ? (
        <>
          <h3>{t('returns.settlement.documents')}</h3>
          <ul>
            {documents.map((doc) => (
              <li key={doc.key}>
                {doc.href ? (
                  <a href={doc.href} target="_blank" rel="noreferrer" className="b2b-account__link">
                    {doc.label}
                  </a>
                ) : (
                  doc.label
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
