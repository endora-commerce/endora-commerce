import { useId, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { webAddressHref } from '@endora-commerce/contracts';
import { useTranslation } from '../../i18n/useTranslation.js';

export interface WebAddressLinkProps {
  /** A stored custom-field value; drawn as a link only when it is a web address. */
  value: unknown;
  /** What is drawn when `value` is not a web address — nothing when omitted. */
  fallback?: ReactNode;
}

/** The host of an address as it was typed: what sits between `//` and the path, without a port. */
function typedHost(address: string): string {
  const authority = address.slice(address.indexOf('//') + 2).split(/[/?#]/, 1)[0] ?? '';
  return authority.replace(/:\d*$/, '');
}

/**
 * The one place a custom-field value becomes a link
 * (`specs/223-project-value-and-parties/` FR-045, FR-046, research R-9).
 *
 * The value is judged again by `webAddressHref` before it is drawn, so a value
 * stored before its field was marked — `javascript:` included — is never a
 * link: it is `fallback`. The link opens in a new tab with
 * `rel="noopener noreferrer nofollow"`, as `ReferenceText` draws a link, and its
 * accessible name says so. A host typed outside ASCII, or percent-encoded, may
 * look like another one, so whenever the host the browser will visit (its
 * `xn--` form) is not the host as typed, it follows the link and describes it
 * (`aria-describedby`), so a screen reader that tabs to the link hears it too.
 *
 * The link is a block of its own inline (`inline-block`): a long address that
 * wraps has one focus ring around it rather than one per line, and on a small
 * screen it is at least 44 px tall (`contracts/admin-surfaces.md` §6).
 *
 * Nothing else builds an `href` from a custom-field value.
 */
export function WebAddressLink({ value, fallback = null }: WebAddressLinkProps): ReactNode {
  const t = useTranslation('core');
  const hostId = useId();
  const href = webAddressHref(value);
  if (href === null) return fallback;
  const visitedHost = new URL(href).hostname;
  const visited = visitedHost === typedHost(href).toLowerCase() ? null : visitedHost;
  return (
    <span className="min-w-0 break-words [overflow-wrap:anywhere]">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        {...(visited !== null ? { 'aria-describedby': hostId } : {})}
        className="inline-block max-w-full rounded-sm py-3 text-primary underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:py-0"
      >
        {href}
        <ExternalLink aria-hidden="true" className="ml-1 inline h-3.5 w-3.5 align-text-bottom" />
        <span className="sr-only"> {t('customFields.webAddress.opensInNewTab')}</span>
      </a>
      {visited !== null ? (
        <span id={hostId} className="ml-1 text-muted-foreground">
          {t('customFields.webAddress.host', { host: visited })}
        </span>
      ) : null}
    </span>
  );
}
