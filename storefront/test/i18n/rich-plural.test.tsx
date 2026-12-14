import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Fragment, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import { MESSAGES, tForLocale, type MessageKey } from '../../lib/i18n/messages';
import { LocalePathProvider, LocalizedLink } from '../../lib/i18n/localized-link';
import { richText } from '../../lib/account/labels';

/**
 * Spec 206 WP-8 (T082, FR-015, FR-039, `contracts/message-format.md` § 3 and § 6) — the
 * storefront's counted sentences fall back between languages as a whole group, and its formatted
 * messages render as React elements: `<strong>`, `<em>`, and the caller's link component —
 * normally `LocalizedLink` with a route the caller built. A message never carries an address and
 * never becomes HTML.
 */

const none = (locale: string) => ({ locale, entries: {}, fallback: {} });

describe('t.plural — group fallback (FR-015)', () => {
  it('selects the reader’s form from the shipped group', () => {
    const t = tForLocale('pl-PL', none('pl-PL'));
    expect(t.plural('chrome.miniCart.count', 1)).toBe('1 pozycja w koszyku');
    expect(t.plural('chrome.miniCart.count', 3)).toBe('3 pozycje w koszyku');
    expect(t.plural('chrome.miniCart.count', 5)).toBe('5 pozycji w koszyku');
  });

  it('takes an overridden group form by form', () => {
    const t = tForLocale('pl-PL', {
      locale: 'pl-PL',
      entries: {
        'chrome.miniCart.count.one': '{count} rzecz',
        'chrome.miniCart.count.few': '{count} rzeczy',
        'chrome.miniCart.count.many': '{count} rzeczy (dużo)',
        'chrome.miniCart.count.other': '{count} rzeczy (inne)',
      },
      fallback: {},
    });
    expect(t.plural('chrome.miniCart.count', 1)).toBe('1 rzecz');
    expect(t.plural('chrome.miniCart.count', 12)).toBe('12 rzeczy (dużo)');
  });

  it('falls back to the English group with English rules when the reader’s language has none', () => {
    // Japanese has one category, `other`: read with Japanese rules, 1 would take English
    // `.other` — "1 items in cart". The group falls back whole, so English rules pick `.one`.
    const t = tForLocale('ja-JP', none('ja-JP'));
    expect(t.plural('chrome.miniCart.count', 1)).toBe('1 item in cart');
    expect(t.plural('chrome.miniCart.count', 4)).toBe('4 items in cart');
  });

  it('uses the reader’s group, with the reader’s rules, once the operator wrote one', () => {
    const t = tForLocale('ja-JP', {
      locale: 'ja-JP',
      entries: { 'chrome.miniCart.count.other': 'カートに {count} 点' },
      fallback: {},
    });
    expect(t.plural('chrome.miniCart.count', 1)).toBe('カートに 1 点');
  });

  it('takes an English override of the group when English answers', () => {
    const t = tForLocale('ja-JP', {
      locale: 'ja-JP',
      entries: {},
      fallback: { 'chrome.miniCart.count.one': 'One thing in your basket', 'chrome.miniCart.count.other': '{count} things' },
    });
    expect(t.plural('chrome.miniCart.count', 1)).toBe('One thing in your basket');
    expect(t.plural('chrome.miniCart.count', 3)).toBe('3 things');
  });

  it('fills {count} with the number formatted for the reader unless the caller formats it', () => {
    const t = tForLocale('pl-PL', none('pl-PL'));
    expect(t.plural('chrome.miniCart.count', 12345)).toBe(`${(12345).toLocaleString('pl-PL')} pozycji w koszyku`);
    expect(t.plural('chrome.miniCart.count', 2, { count: 'dwie' })).toBe('dwie pozycje w koszyku');
  });

  it('answers the base key for a group no language has', () => {
    expect(tForLocale('pl-PL', none('pl-PL')).plural('no.such.group', 2)).toBe('no.such.group');
  });

  it('takes the group’s shape from the English source, never from the overrides (isSourcePluralGroup)', () => {
    // Not a group in the English catalogue: overrides cannot make it one, so `.one` is never
    // selected and the key reads as the ordinary message `<base>.other`.
    const t = tForLocale('pl-PL', {
      locale: 'pl-PL',
      entries: { 'operator.made.one': 'jeden', 'operator.made.other': '{count} wiele' },
      fallback: {},
    });
    expect(t.plural('operator.made', 1)).toBe('1 wiele');
  });
});

describe('t.rich — formatted messages as elements (FR-039)', () => {
  const plEn: ChannelUrlLanguage[] = [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
  ];
  const KEY = 'auth.signOut.button' as MessageKey;
  const formatted = (text: string) => tForLocale('pl-PL', { locale: 'pl-PL', entries: { [KEY]: text }, fallback: {} });

  function inStore(node: ReactNode): string {
    return renderToString(
      <LocalePathProvider value={{ languages: plEn, aliases: [], current: 'pl-PL' }}>{node}</LocalePathProvider>,
    );
  }

  it('renders <b>, <i> and a named link through LocalizedLink', () => {
    const t = formatted('Przeczytaj <link:terms>regulamin</link:terms>, <b>{name}</b> — <i>teraz</i>');
    const html = inStore(
      t.rich(KEY, {
        values: { name: 'Ada' },
        links: { terms: (children) => <LocalizedLink href="/terms">{children}</LocalizedLink> },
      }),
    );
    expect(html).toContain('<a href="/pl/terms">regulamin</a>');
    expect(html).toContain('<strong>Ada</strong>');
    expect(html).toContain('<em>teraz</em>');
  });

  it('escapes values — a value is text, never markup', () => {
    const t = formatted('Witaj <b>{name}</b>');
    const html = inStore(t.rich(KEY, { values: { name: '<script>alert(1)</script>' } }));
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('takes React nodes as values, which is what richText did', () => {
    const t = formatted('Dostępne {available} z {granted}');
    const html = inStore(t.rich(KEY, { values: { available: <strong>10 zł</strong>, granted: '20 zł' } }));
    expect(html).toBe('Dostępne <strong>10 zł</strong> z <!-- -->20 zł');
  });

  it('renders a link the caller did not supply as its text only — the message holds no address', () => {
    const html = inStore(formatted('Zobacz <link>tutaj</link>').rich(KEY));
    expect(html.replace(/<!-- -->/g, '')).toBe('Zobacz tutaj');
  });

  it('a formatted message read through plain t() drops its tags and keeps its words', () => {
    const t = formatted('Przeczytaj <link:terms>regulamin</link:terms> i <b>{name}</b>');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(t(KEY)).toBe('Przeczytaj regulamin i {name}');
    warn.mockRestore();
  });

  it('no storefront i18n source writes a translation as HTML', () => {
    const dir = resolve(import.meta.dirname, '../../lib/i18n');
    const files = readdirSync(dir).filter((name) => /\.(ts|tsx)$/.test(name));
    for (const name of [...files.map((f) => join(dir, f)), resolve(dir, '../account/labels.tsx')]) {
      expect(readFileSync(name, 'utf8'), name).not.toMatch(/dangerouslySetInnerHTML/);
    }
  });
});

describe('richText — the value half of the same helper, output unchanged', () => {
  /** `richText` as it was before spec 206 (`lib/account/labels.tsx`), the reference. */
  function previousRichText(template: string, values: Readonly<Record<string, ReactNode>>): ReactNode {
    const parts = template.split(/\{(\w+)\}/g);
    return parts.map((part, i) => {
      if (i % 2 === 0) return part === '' ? null : <Fragment key={i}>{part}</Fragment>;
      return Object.prototype.hasOwnProperty.call(values, part) ? (
        <Fragment key={i}>{values[part]}</Fragment>
      ) : (
        <Fragment key={i}>{`{${part}}`}</Fragment>
      );
    });
  }

  const templates = [
    ...new Set(
      Object.values(MESSAGES).flatMap((dictionary) => Object.values(dictionary).filter((text) => /\{\w+\}/.test(text))),
    ),
  ];

  it('covers the catalogue', () => {
    expect(templates.length).toBeGreaterThan(100);
  });

  it('renders every catalogue sentence with placeholders exactly as before', () => {
    const differences: string[] = [];
    for (const template of templates) {
      const names = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
      // Every other placeholder is a node, the rest strings; the last one is left out, so the
      // "placeholder with no value stays visible" branch is held too.
      const values: Record<string, ReactNode> = {};
      names.slice(0, -1).forEach((name, i) => {
        values[name] = i % 2 === 0 ? <strong>{name.toUpperCase()}</strong> : `v-${name}`;
      });
      const before = renderToString(<>{previousRichText(template, values)}</>);
      const after = renderToString(<>{richText(template, values)}</>);
      if (before !== after) differences.push(`${template}\n  before: ${before}\n  after:  ${after}`);
    }
    expect(differences).toEqual([]);
  });
});
