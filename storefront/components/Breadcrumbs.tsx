import type { ReactNode } from 'react';
import { LocalizedLink } from '../lib/i18n/localized-link';
import { tForLocale } from '../lib/i18n/messages';
import { BreadcrumbListJsonLd } from './seo/BreadcrumbListJsonLd';

export interface BreadcrumbCrumb {
  /**
   * The crumb's path, or `null` for a crumb with nowhere to go — a CMS page's
   * ancestor that the visiting channel does not serve (feature 163, FR-030a).
   * Such a crumb renders as text and carries no JSON-LD `item`.
   */
  href: string | null;
  label: string;
}

/**
 * The colour scheme the trail sits on (feature 163, FR-031). `light`, the
 * default, keeps the trail's own colours; on `muted` and `dark` the trail reads
 * the scheme's variables, which the surrounding `data-cmsb-scheme` binds — R22J
 * (T394): the links in the scheme's muted text (its text on hover), the current
 * page in its text colour.
 */
export type BreadcrumbsScheme = 'light' | 'muted' | 'dark';

const TRAIL_CLASS = 'm-0 mb-[16px] flex list-none flex-wrap gap-[6px] p-0 text-[12px]';
/**
 * R19C (T267): on a painted band the trail has no bottom margin — it would
 * collapse out of the band and open a strip of the page background under it.
 * The band pads itself instead (`app/(content)/[...slug]/page.tsx`).
 */
const PAINTED_TRAIL_CLASS = 'm-0 mb-0 flex list-none flex-wrap gap-[6px] p-0 text-[12px]';
/**
 * A crumb's link is 24px high, the smallest target WCAG 2.2 allows (2.5.8); its text alone is 16px
 * (issue #3429). The crumb is a flex row, so the separator and the current page stay on one line with it.
 */
const LINK_CLASS = 'inline-flex min-h-[24px] items-center';
const CRUMB_CLASS = "inline-flex min-h-[24px] items-center before:mr-[6px] before:text-line-strong before:content-['›'] first:before:hidden";
const SCHEME_CRUMB_CLASS =
  "inline-flex min-h-[24px] items-center before:mr-[6px] before:text-[color:var(--cmsb-border,#d9e0e7)] before:content-['›'] first:before:hidden";
const SCHEME_TRAIL_COLOURS =
  'text-[color:var(--cmsb-fg-muted,#64748b)] [&_a]:text-[color:var(--cmsb-fg-muted,#64748b)] [&_a:hover]:text-[color:var(--cmsb-fg,#15202b)]';
const SCHEME_CURRENT_CLASS = 'text-[color:var(--cmsb-fg,#15202b)]';

/**
 * Renders the navigation trail with `BreadcrumbList` JSON-LD so crawlers
 * pick the structured data up directly (Principle VII / FR-103).
 *
 * The JSON-LD `item` is absolute, as schema.org's `ListItem` expects, on the
 * page's origin (`origin`, from `pageOrigin()`: the channel's storefront
 * origin, else `siteUrl()`), and carries the page's language prefix as the
 * visible link does (issue #2879); the visible links stay paths, like every
 * other link here. The origin is a prop, not read here, so the trail stays a
 * synchronous component and a page that renders it cannot forget to pass it.
 */
export function Breadcrumbs(props: {
  crumbs: BreadcrumbCrumb[];
  scheme?: BreadcrumbsScheme;
  /** The page's locale, for the trail's landmark name (issue #85). */
  locale: string;
  /** The page's origin, `(await pageOrigin()).toString()`, for the JSON-LD `item`s. */
  origin: string;
}): ReactNode {
  if (props.crumbs.length === 0) return null;
  const painted = props.scheme !== undefined && props.scheme !== 'light';
  return (
    <nav aria-label={tForLocale(props.locale)('chrome.breadcrumbs.label')}>
      {/*
        Migrated to utilities (was .b2b-breadcrumbs). Spacing/size use arbitrary px to
        preserve exact parity — the storefront root font-size is 14px, so Tailwind's
        rem-based scales would not equal the original absolute px. Colours use semantic
        tokens. The '›' separator is a before: pseudo-element on every li except the first.
      */}
      <ol
        className={
          painted
            ? `${PAINTED_TRAIL_CLASS} ${SCHEME_TRAIL_COLOURS}`
            : `${TRAIL_CLASS} text-muted`
        }
      >
        {props.crumbs.map((c, idx) => (
          <li
            key={`${idx}:${c.href ?? ''}`}
            className={painted ? SCHEME_CRUMB_CLASS : CRUMB_CLASS}
          >
            {idx === props.crumbs.length - 1 ? (
              <span aria-current="page" {...(painted ? { className: SCHEME_CURRENT_CLASS } : {})}>
                {c.label}
              </span>
            ) : c.href !== null ? (
              <LocalizedLink href={c.href} className={LINK_CLASS}>{c.label}</LocalizedLink>
            ) : (
              <span>{c.label}</span>
            )}
          </li>
        ))}
      </ol>
      <BreadcrumbListJsonLd crumbs={props.crumbs} origin={props.origin} />
    </nav>
  );
}
