import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { preferredContentLanguage, useAdminName } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #2597 — a record's per-language name in the admin's language, for any
 * enabled admin language and not only `en` / `pl`.
 *
 * The order (architect ruling Q1 (b) of 2026-12-17): the exact tag, a tag of
 * the same primary language, the record's own default, English, then **any**
 * non-empty name, and only then the slug or code the caller passes — so a
 * German admin sees a Polish-only category under its Polish name rather than
 * under its slug.
 */

function nameIn(language: string): ReturnType<typeof useAdminName> {
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={{}} initialFallbackBundle={{}}>
      <>{children}</>
    </TranslationProvider>
  );
  return renderHook(() => useAdminName(), { wrapper }).result.current;
}

describe('useAdminName', () => {
  it('names a record in a German admin’s language by the same primary language', () => {
    expect(nameIn('de')({ 'en-US': 'Screws', 'de-DE': 'Schrauben' }, 'screws')).toBe('Schrauben');
  });

  it('prefers the exact tag to another tag of the same language', () => {
    expect(nameIn('de')({ 'de-AT': 'Schrauben (AT)', de: 'Schrauben' }, 'screws')).toBe('Schrauben');
  });

  it('shows a name in a third language before the slug', () => {
    expect(nameIn('de')({ 'pl-PL': 'Śruby' }, 'screws')).toBe('Śruby');
  });

  it('takes the primary rung for English too, ahead of any other language', () => {
    expect(nameIn('en')({ 'pl-PL': 'Śruby', 'en-GB': 'Bolts' }, 'screws')).toBe('Bolts');
  });

  it('reads the record’s default before English', () => {
    expect(nameIn('de')({ 'en-US': 'Screws' }, 'screws', 'Schraubensortiment')).toBe('Schraubensortiment');
  });

  it('reads English before any other language when there is no default', () => {
    expect(nameIn('de')({ 'pl-PL': 'Śruby', 'en-US': 'Screws' }, 'screws', null)).toBe('Screws');
  });

  it('skips blank names', () => {
    expect(nameIn('de')({ 'de-DE': '  ', 'en-US': 'Screws' }, 'screws')).toBe('Screws');
    expect(nameIn('de')({ 'de-DE': '', 'pl-PL': ' ' }, 'screws')).toBe('screws');
  });

  it('falls back to the slug or code when nothing names the record', () => {
    const name = nameIn('de');
    expect(name({}, 'screws')).toBe('screws');
    expect(name(null, 'screws')).toBe('screws');
    expect(name(undefined, 'screws')).toBe('screws');
  });

  it('returns a legacy single-string name as it is', () => {
    expect(nameIn('de')('Screws', 'screws')).toBe('Screws');
    expect(nameIn('de')('', 'screws')).toBe('screws');
  });
});

describe('preferredContentLanguage', () => {
  it('picks the first offered code of the admin’s primary language', () => {
    expect(preferredContentLanguage(['en-US', 'pl-PL'], 'pl')).toBe('pl-PL');
    expect(preferredContentLanguage(['de-AT', 'de-DE', 'en-US'], 'de')).toBe('de-AT');
    expect(preferredContentLanguage(['en-US', 'DE-de'], 'de')).toBe('DE-de');
  });

  it('compares primary subtags when the admin language is a full tag', () => {
    expect(preferredContentLanguage(['en-US', 'de'], 'de-CH')).toBe('de');
  });

  it('falls back to the first code, then to null', () => {
    expect(preferredContentLanguage(['en-US', 'pl-PL'], 'de')).toBe('en-US');
    expect(preferredContentLanguage([], 'de')).toBeNull();
  });
});
