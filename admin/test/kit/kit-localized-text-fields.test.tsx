import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2600 — the per-language name editor every admin screen composes: one
 * field per language the sales channels offer (never exactly English and
 * Polish), a stored language no channel offers shown read-only, and a save that
 * keeps every stored language the form did not change.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { LocalizedTextFields, contentLanguageFallback, localizedTextToSave, useContentLanguageOffer } = await import(
  '@endora-commerce/admin-kit/components'
);

const coreEn = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/en.json'), 'utf8')) as Record<string, string>;

function channels(languages: string[] | 'down'): void {
  getSpy.mockImplementation((url: string) => {
    if (languages === 'down') return Promise.reject(new Error('down'));
    if (url.startsWith('/api/v1/admin/sales-channels?')) return Promise.resolve({ items: [{ code: 'web', defaultLanguage: 'en-US' }] });
    return Promise.resolve({ code: 'web', languages });
  });
}

function wrapper(language: string) {
  return function Wrapper({ children }: { children: ReactNode }): ReactNode {
    return (
      <TranslationProvider language={language as never} initialBundle={{ core: coreEn }} initialFallbackBundle={{ core: coreEn }}>
        {children}
      </TranslationProvider>
    );
  };
}

afterEach(() => {
  getSpy.mockReset();
});

describe('useContentLanguageOffer', () => {
  it('offers the channels’ languages, German included, and flags a stored one no channel offers', async () => {
    channels(['de-DE', 'en-US']);
    const { result } = renderHook(() => useContentLanguageOffer(['en-US', 'fr-FR']), { wrapper: wrapper('en') });
    await waitFor(() => expect(result.current.degraded).toBeNull());
    expect(result.current.editable).toEqual(['de-DE', 'en-US']);
    expect(result.current.outside).toEqual(['fr-FR']);
  });

  it('falls back to the stored languages plus the admin’s own when the channels cannot be read', async () => {
    channels('down');
    const { result } = renderHook(() => useContentLanguageOffer(['pl-PL']), { wrapper: wrapper('de') });
    await waitFor(() => expect(result.current.degraded).toBe('failed'));
    expect(result.current.editable).toEqual(['pl-PL', 'de']);
  });
});

describe('contentLanguageFallback', () => {
  it('prefers a stored tag of the admin language, then the canonical tag, never narrowing to en/pl', () => {
    expect(contentLanguageFallback(['de-AT'], 'de')).toEqual(['de-AT']);
    expect(contentLanguageFallback([], 'pl')).toEqual(['pl-PL']);
    expect(contentLanguageFallback([], 'de')).toEqual(['de']);
  });
});

describe('localizedTextToSave', () => {
  it('keeps every language the form holds and drops the blank ones', () => {
    expect(localizedTextToSave({ 'en-US': 'Card', 'pl-PL': '  ', 'fr-FR': 'Carte' })).toEqual({ 'en-US': 'Card', 'fr-FR': 'Carte' });
  });
});

describe('LocalizedTextFields', () => {
  it('draws one labelled field per editable language and a read-only, flagged one per outside language', () => {
    const onChange = vi.fn();
    render(
      <LocalizedTextFields
        idBase="name"
        offer={{ editable: ['de-DE', 'en-US'], outside: ['fr-FR'], degraded: null }}
        values={{ 'en-US': 'Card', 'fr-FR': 'Carte' }}
        onChange={onChange}
        fieldLabel={(language: string): string => `Name — ${language}`}
      />,
      { wrapper: wrapper('en') },
    );
    const german = screen.getByLabelText('Name — German (Germany)') as HTMLInputElement;
    expect(german.value).toBe('');
    fireEvent.change(german, { target: { value: 'Karte' } });
    expect(onChange).toHaveBeenCalledWith('de-DE', 'Karte');
    expect((screen.getByLabelText('Name — English (United States)') as HTMLInputElement).value).toBe('Card');
    const french = screen.getByLabelText('Name — French (France)') as HTMLInputElement;
    expect(french.readOnly).toBe(true);
    expect(document.getElementById(french.getAttribute('aria-describedby') ?? '')?.textContent).toBe(coreEn['localizedTextFields.outside.hint']);
    expect(screen.getByText(coreEn['localizedTextFields.outside.badge']!)).toBeTruthy();
  });

  it('says why while the channels load, with no field to type into', () => {
    render(
      <LocalizedTextFields
        idBase="name"
        offer={{ editable: ['en-US'], outside: [], degraded: 'loading' }}
        values={{}}
        onChange={vi.fn()}
        fieldLabel={(language: string): string => language}
      />,
      { wrapper: wrapper('en') },
    );
    expect(screen.getByRole('status').textContent).toBe(coreEn['localizedTextFields.loading']);
    expect(document.querySelectorAll('input')).toHaveLength(0);
  });
});
