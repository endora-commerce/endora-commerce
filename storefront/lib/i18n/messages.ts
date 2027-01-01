import { account } from './messages/account';
import { auth } from './messages/auth';
import { chrome } from './messages/chrome';
import { communicationConsents } from './messages/communication-consents';
import { commerce } from './messages/commerce';
import { content } from './messages/content';
import { core } from './messages/core';
import { forms } from './messages/forms';
import { reviews } from './messages/reviews';
import { withdraw } from './messages/withdraw';
import type { NamespaceKey } from './messages/define';
import type { ReactNode } from 'react';
import {
  formatPlain,
  hasMessageTags,
  isSourcePluralGroup,
  PLURAL_CATEGORIES,
  resolvePluralGroup,
  type PluralCategory,
  type PluralForms,
} from '@endora-commerce/contracts';
import { renderRich, type RichOptions } from './rich';
import { requestOverrides, type TranslationOverrides } from './overrides-scope';

export type { TranslationOverrides } from './overrides-scope';

/**
 * Tiny in-tree message catalogue. The reference theme uses this for
 * navigation labels, button captions, and other chrome that is *not*
 * editorial content (CMS pages cover editorial).
 *
 * Themes typically override `components/*` rather than message keys. A
 * theme's own keys go in a namespace file of its own under `./messages/`,
 * added to `MESSAGE_NAMESPACES` below; do not replace this file — the
 * release's components name keys only the release's namespaces carry
 * (`docs/docs/upgrading-an-instance/0.109.0.md`, "the message catalogue is split
 * into namespaces").
 */

export type SupportedLocale = string;

/**
 * The catalogue's namespaces (issue #85), one file per area of the storefront
 * under `./messages/`. A new key goes in the namespace of the area that renders
 * it — never here, so branches keying different areas never touch this file.
 *
 * `core` holds every key that existed when the catalogue was split; the five
 * others are the areas the remaining hard-coded strings are keyed into. No key
 * may be declared in two namespaces: the merge below would silently keep the
 * later one, so `test/i18n/message-namespaces.test.ts` refuses it.
 */
export const MESSAGE_NAMESPACES = {
  core,
  commerce,
  account,
  auth,
  chrome,
  content,
  forms,
  communicationConsents,
  reviews,
  withdraw,
} as const;

type Namespaces = typeof MESSAGE_NAMESPACES;

/** Every catalogue key — the union of the namespaces' keys, derived rather than written. */
export type MessageKey = { [N in keyof Namespaces]: NamespaceKey<Namespaces[N]> }[keyof Namespaces];

function merged(locale: 'en-US' | 'pl-PL'): Record<MessageKey, string> {
  return Object.assign(
    {},
    ...Object.values(MESSAGE_NAMESPACES).map((namespace) => namespace[locale]),
  ) as Record<MessageKey, string>;
}

export const MESSAGES: Record<string, Record<MessageKey, string>> = {
  'en-US': merged('en-US'),
  'pl-PL': merged('pl-PL'),
};

/**
 * The locales this catalogue carries.
 *
 * Derived from the catalogue rather than written beside it, so a third language
 * is reachable by the outage notice the moment its block exists and there is no
 * second list to keep in step.
 */
export const CATALOGUE_LOCALES: readonly string[] = Object.keys(MESSAGES);

/**
 * A translator for one page language: `t(key)` answers plain text, as it always did, and
 * `t.plural` / `t.rich` are the storefront's `tPlural` and `tRich` (spec 206,
 * `contracts/message-format.md` § 3 and § 6).
 */
export interface Translator {
  (key: MessageKey): string;
  /**
   * A counted sentence keyed `<base>.<category>` (`chrome.miniCart.count.one` … `.other`). The
   * first language that has the group — the page's, then English — answers it whole, and the form
   * is selected with that language's plural rules, so forms are never mixed across languages
   * (FR-015). `{count}` is the number formatted for the page's locale unless `values` gives it.
   * Whether `base` is a group is decided by the English source (`isSourcePluralGroup`: `.other`
   * and at least one other category); a key that is not one reads as the message `<base>.other`,
   * and a key with neither answers its base.
   */
  plural(base: string, count: number, values?: Readonly<Record<string, string>>): string;
  /**
   * A formatted message as React elements: `<b>` → `<strong>`, `<i>` → `<em>`, `<link:name>` →
   * `links.name(children)`, normally a `LocalizedLink` to a route the caller built (`./rich`).
   */
  rich(key: MessageKey, options?: RichOptions): ReactNode;
}

const NO_ENTRIES: Readonly<Record<string, string>> = Object.freeze({});
const warnedPlainReads = new Set<string>();

/**
 * The page language's translator.
 *
 * The lookup is the catalogue's own — the locale's text, then `en-US`, then the key — with the
 * operator's wording laid over it (spec 206, FR-004): the page language's overrides first and,
 * for a locale the catalogue does not ship, the English overrides beneath its English fallback.
 *
 * Where the overrides come from:
 *
 *  - **Server components** pass nothing. What `loadTranslationOverrides()` (`./overrides`) loaded
 *    in this request — `getServerContext()` loads it for the page's locale and channel — is merged
 *    in. Nothing here reads the request, so translating adds no request-time dependency.
 *  - **Client components** call `useTranslator(locale)` (`./translation-overrides`), which passes
 *    the overrides `TranslationOverridesProvider` holds. A client component calling `tForLocale`
 *    directly shows the shipped text.
 *
 * Overrides of another locale than `locale` are ignored.
 */
export function tForLocale(locale: string, overrides?: TranslationOverrides): Translator {
  const applied = overrides ? (overrides.locale === locale ? overrides : undefined) : requestOverrides(locale);
  const entries = applied?.entries ?? NO_ENTRIES;
  const fallback = applied?.fallback ?? NO_ENTRIES;
  const shipped: Readonly<Record<string, string>> | undefined = MESSAGES[locale];
  const english: Readonly<Record<string, string>> = MESSAGES['en-US']!;

  const own = (key: string): string | undefined => entries[key] ?? shipped?.[key];
  const inEnglish = (key: string): string | undefined => fallback[key] ?? english[key];
  const message = (key: string): string | undefined => own(key) ?? inEnglish(key);

  const t = ((key: MessageKey): string => {
    const text = message(key);
    if (text === undefined) return key;
    if (!text.includes('<') || !hasMessageTags(text)) return text;
    warnPlainRead(key);
    return formatPlain(text);
  }) as Translator;

  t.plural = (base, count, values) => {
    const filled = { count: formatNumber(count, locale), ...values };
    // Whether `base` is a group is the English source's answer, never an override's: a lone
    // `<base>.other` (or keys only an override has) is an ordinary message, read as one.
    if (!isSourcePluralGroup(english, base)) {
      const single = message(`${base}.other`);
      return single === undefined ? base : formatPlain(single, filled);
    }
    const group = (read: (key: string) => string | undefined): PluralForms => {
      const forms: Partial<Record<PluralCategory, string>> = {};
      for (const category of PLURAL_CATEGORIES) {
        const text = read(`${base}.${category}`);
        if (text !== undefined) forms[category] = text;
      }
      return forms;
    };
    const chain = locale === 'en-US' ? ['en-US'] : [locale, 'en-US'];
    const resolved = resolvePluralGroup(chain, (language) => group(language === locale ? own : inEnglish), count);
    if (resolved === undefined) return base;
    return formatPlain(resolved.text, filled);
  };

  t.rich = (key, options) => renderRich(message(key) ?? key, options);

  return t;
}

function formatNumber(count: number, locale: string): string {
  try {
    return count.toLocaleString(locale);
  } catch {
    return String(count);
  }
}

/** A formatted message read as plain text loses its emphasis and links; said once per key in development. */
function warnPlainRead(key: string): void {
  if (process.env.NODE_ENV === 'production' || warnedPlainReads.has(key)) return;
  warnedPlainReads.add(key);
  console.warn(`[i18n] "${key}" is a formatted message read as plain text; t.rich() keeps its formatting.`);
}
