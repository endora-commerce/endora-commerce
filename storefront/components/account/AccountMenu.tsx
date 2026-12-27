'use client';

import { usePathname } from 'next/navigation';
import { useRef, useState, type ReactNode } from 'react';
import { stripLocalePrefix } from '../../lib/i18n/locale-path';
import { LocalizedLink, useUrlLanguageState } from '../../lib/i18n/localized-link';

export interface AccountMenuEntry {
  readonly href: string;
  readonly label: string;
}

const pathOf = (href: string): string => href.split('?')[0]!;

/** The entry of the page at `pathname`: its own, or the one of the list it belongs to; the closest wins. */
export function currentAccountEntry(entries: readonly AccountMenuEntry[], pathname: string): AccountMenuEntry | null {
  return entries
    .filter(({ href }) => {
      const path = pathOf(href);
      // The profile is no parent of the pages under `/account/`.
      return pathname === path || (path !== '/account' && pathname.startsWith(`${path}/`));
    })
    .reduce<AccountMenuEntry | null>((best, entry) => (best && pathOf(best.href).length >= pathOf(entry.href).length ? best : entry), null);
}

/**
 * The links of the account area (issue #3224). Beside the page on a wide
 * screen; on a phone they are folded behind one button, which names the page
 * the customer is on. `globals.css` decides which of the two it is.
 *
 * `children` stand under the links: the sign-out button.
 */
export function AccountMenu({
  entries,
  label,
  children,
}: {
  readonly entries: readonly AccountMenuEntry[];
  /** The button's caption, translated by the caller. */
  readonly label: string;
  readonly children: ReactNode;
}): ReactNode {
  const urlState = useUrlLanguageState();
  const pathname = stripLocalePrefix(usePathname() ?? '/', urlState);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = currentAccountEntry(entries, pathname);

  // The layout stays while the page changes, so a followed link folds the menu
  // itself. Focus goes to the button before the link is hidden; on a wide
  // screen the button is not rendered and the link keeps it.
  const fold = (): void => {
    if (!open) return;
    toggle.current?.focus({ preventScroll: true });
    setOpen(false);
  };

  return (
    <>
      <button
        ref={toggle}
        type="button"
        className="b2b-account__menu-toggle"
        aria-expanded={open}
        aria-controls="account-menu"
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0">
          <span className="block">{label}</span>
          {current ? <span className="b2b-account__menu-current">{current.label}</span> : null}
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" className={open ? 'shrink-0 rotate-180' : 'shrink-0'}>
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div id="account-menu" className="b2b-account__menu" data-open={open}>
        {entries.map(({ href, label: name }) => (
          <LocalizedLink
            key={href}
            href={href}
            onClick={fold}
            {...(current?.href === href ? { 'aria-current': pathname === pathOf(href) ? ('page' as const) : ('true' as const) } : {})}
          >
            {name}
          </LocalizedLink>
        ))}
        {children}
      </div>
    </>
  );
}
