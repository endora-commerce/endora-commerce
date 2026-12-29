import type { ReactNode } from 'react';
import type { QuotePayerRefusal } from '../../lib/api/orders';
import { tForLocale, type Translator } from '../../lib/i18n/messages';
import { LocalizedLink } from '../../lib/i18n/localized-link';

/**
 * Issue #3309 — the quote the basket comes from names its payer, and that payer cannot pay for the
 * order now, so placement will stop it (`422 QUOTE_PAYER_NOT_USABLE`). Says what to do in the
 * sentence placement refuses with. Rendered like `QuoteValidityNotice` beside it.
 */
export function QuotePayerNotice({
  id,
  refusal,
  locale,
  t: providedTranslator,
}: {
  /** The id the blocked Place Order button points at with `aria-describedby`. */
  id: string;
  /** `mismatch`: the page shows another payer than the quote names now, and has to be loaded again. */
  refusal: QuotePayerRefusal | 'mismatch' | null;
  locale: string;
  t?: Translator;
}): ReactNode {
  if (refusal === null) return null;
  const t = providedTranslator ?? tForLocale(locale);
  const headingId = `${id}-heading`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="b2b-auth__warning my-[16px] rounded-md px-[16px] py-[14px] text-[14px]"
    >
      <h3 id={headingId} className="m-0 mb-1 text-[15px] font-semibold">
        {t('checkout.quotePayer.heading')}
      </h3>
      <p className="m-0 text-[13px] text-warn">{t(`commerce.error.QUOTE_PAYER_NOT_USABLE.${refusal}`)}</p>
      {refusal === 'choose_in_cart' ? (
        <LocalizedLink
          href="/cart"
          className="mt-3 inline-flex min-h-[44px] items-center rounded-sm border border-line-strong bg-surface px-[14px] text-[14px] font-medium text-fg no-underline hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          ← {t('checkout.quoteEnded.toCart')}
        </LocalizedLink>
      ) : null}
    </section>
  );
}
