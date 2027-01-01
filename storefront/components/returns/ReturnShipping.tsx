import type { ReactNode } from 'react';
import type { ReturnCostBearer, ReturnShipping } from '@endora-commerce/contracts';
import type { MessageKey } from '../../lib/i18n/messages';

type T = (key: MessageKey) => string;

/** Who pays for sending the goods back, in one neutral sentence (issue #3896); nothing when unstated. */
export function ReturnCostSentence({ bearer, t }: { bearer: ReturnCostBearer | undefined; t: T }): ReactNode {
  if (!bearer) return null;
  return <p className="b2b-auth__notice">{t(bearer === 'shop' ? 'returns.shipping.costByShop' : 'returns.shipping.costByCustomer')}</p>;
}

function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale, 'en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Where to send the goods back and who pays for it (issues #3777, #3896), as the case says it:
 * each part only when the backend sent it, and nothing at all without either.
 */
export function ReturnShippingNotice({
  shipping,
  t,
  locale,
}: {
  shipping: ReturnShipping | undefined;
  t: T;
  locale: string;
}): ReactNode {
  if (!shipping || (!shipping.address && !shipping.costBearer)) return null;
  const { address } = shipping;
  return (
    <section className="b2b-stacked__card">
      {address ? (
        <>
          <p className="m-0">{t('returns.shipping.sendTo')}</p>
          <address className="not-italic text-fg">
            {address.name}
            {address.company ? (
              <>
                <br />
                {address.company}
              </>
            ) : null}
            <br />
            {address.street}
            <br />
            {address.postalCode} {address.city}
            <br />
            {countryName(address.countryCode, locale)}
            {address.phone ? (
              <>
                <br />
                {address.phone}
              </>
            ) : null}
          </address>
        </>
      ) : null}
      <ReturnCostSentence bearer={shipping.costBearer} t={t} />
    </section>
  );
}
