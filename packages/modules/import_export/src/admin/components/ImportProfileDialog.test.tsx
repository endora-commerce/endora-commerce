// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ImportProfile } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Spec 216, US3 (T082; FR-010, FR-012, FR-042; `contracts/admin-api.md` §3) — the import profile's
 * **Allow SEO metadata columns** choice: a checkbox with its help text, sent as `allowSeoColumns`;
 * hidden while `seo` is not present, and then left out of the request so the stored value is kept;
 * and an "SEO" badge on opted-in profiles in the profiles list.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();
const presence = { seo: true };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      patch: (...args: unknown[]) => patchSpy(...args),
      put: vi.fn(),
      delete: vi.fn(),
    },
    useModulePresence: () => ({ isPresent: (id: string): boolean => (id === 'seo' ? presence.seo : true) }),
  };
});

const { ImportProfileDialog } = await import('./ImportProfileDialog.js');
const { ImportProfilesSection } = await import('./ImportProfilesSection.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

function tr(key: string, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing import_export key ${key}`);
  return raw;
}

/** The text of the elements an `aria-describedby` names, as a screen reader reads it. */
function descriptionOf(element: HTMLElement): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
}

const PROFILE_ID = '22222222-2222-4222-8222-222222222201';

function profileFixture(overrides: Partial<ImportProfile> = {}): ImportProfile {
  return {
    id: PROFILE_ID,
    name: 'PIM nightly',
    entity: 'products',
    sourceLanguageForGlobal: null,
    localeMapping: [],
    allowSeoColumns: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function wrap(node: React.ReactNode, language: 'en' | 'pl' = 'en'): React.ReactElement {
  return (
    <TranslationProvider language={language} initialBundle={{ import_export: language === 'pl' ? plBundle : enBundle }}>
      {node}
    </TranslationProvider>
  );
}

function renderDialog(profile: ImportProfile | null, language: 'en' | 'pl' = 'en'): { onSaved: ReturnType<typeof vi.fn> } {
  const onSaved = vi.fn();
  render(wrap(<ImportProfileDialog profile={profile} onClose={vi.fn()} onSaved={onSaved} />, language));
  return { onSaved };
}

beforeEach(() => {
  presence.seo = true;
  getSpy.mockReset();
  postSpy.mockReset();
  patchSpy.mockReset();
  getSpy.mockResolvedValue({ data: [] });
  postSpy.mockResolvedValue({ data: profileFixture() });
  patchSpy.mockResolvedValue({ data: profileFixture() });
});

afterEach(() => {
  cleanup();
});

describe('ImportProfileDialog — Allow SEO metadata columns', () => {
  it('offers the checkbox, off for a new profile, described by its help text', () => {
    renderDialog(null);
    const box = screen.getByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns') });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(descriptionOf(box)).toBe(tr('importProfiles.field.allowSeoColumnsHint'));
  });

  it('creates a profile with allowSeoColumns: true once ticked', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderDialog(null);
    await user.type(screen.getByLabelText(tr('importProfiles.field.name')), 'Agency SEO rewrite');
    await user.click(screen.getByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns') }));
    await user.click(screen.getByRole('button', { name: tr('importProfiles.save') }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(postSpy).toHaveBeenCalledWith(
      '/api/v1/admin/import-export/profiles',
      expect.objectContaining({ name: 'Agency SEO rewrite', entity: 'products', allowSeoColumns: true }),
    );
  });

  it('creates a profile with allowSeoColumns: false when left off', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderDialog(null);
    await user.type(screen.getByLabelText(tr('importProfiles.field.name')), 'PIM nightly');
    await user.click(screen.getByRole('button', { name: tr('importProfiles.save') }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(postSpy.mock.calls[0]?.[1]).toMatchObject({ allowSeoColumns: false });
  });

  it('shows a stored opt-in ticked and sends allowSeoColumns: false when it is switched off', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderDialog(profileFixture({ allowSeoColumns: true }));
    const box = screen.getByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns') });
    expect((box as HTMLInputElement).checked).toBe(true);
    await user.click(box);
    await user.click(screen.getByRole('button', { name: tr('importProfiles.save') }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(patchSpy).toHaveBeenCalledWith(
      `/api/v1/admin/import-export/profiles/${PROFILE_ID}`,
      expect.objectContaining({ allowSeoColumns: false }),
    );
  });

  it('is toggled from the keyboard: Tab reaches it and Space ticks it', async () => {
    const user = userEvent.setup();
    renderDialog(null);
    const box = screen.getByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns') });
    // Name, source language for Global, then the checkbox: it sits with the profile's own settings.
    screen.getByLabelText(tr('importProfiles.field.name')).focus();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(box);
    await user.keyboard(' ');
    expect((box as HTMLInputElement).checked).toBe(true);
  });

  it('is hidden while seo is not present, and the stored value is kept on save', async () => {
    presence.seo = false;
    const user = userEvent.setup();
    const { onSaved } = renderDialog(profileFixture({ allowSeoColumns: true }));
    expect(screen.queryByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns') })).toBeNull();
    expect(screen.queryByText(tr('importProfiles.field.allowSeoColumnsHint'))).toBeNull();
    await user.click(screen.getByRole('button', { name: tr('importProfiles.save') }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // An absent member leaves the stored choice as it is (`updateImportProfileRequestSchema`).
    expect(patchSpy.mock.calls[0]?.[1]).not.toHaveProperty('allowSeoColumns');
  });

  it('creates without the member while seo is not present (the server default, off)', async () => {
    presence.seo = false;
    const user = userEvent.setup();
    const { onSaved } = renderDialog(null);
    await user.type(screen.getByLabelText(tr('importProfiles.field.name')), 'PIM nightly');
    await user.click(screen.getByRole('button', { name: tr('importProfiles.save') }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(postSpy.mock.calls[0]?.[1]).not.toHaveProperty('allowSeoColumns');
  });

  it('labels the checkbox and its help text in Polish', () => {
    renderDialog(null, 'pl');
    const box = screen.getByRole('checkbox', { name: tr('importProfiles.field.allowSeoColumns', plBundle) });
    expect(descriptionOf(box)).toBe(tr('importProfiles.field.allowSeoColumnsHint', plBundle));
    expect(tr('importProfiles.field.allowSeoColumns', plBundle)).not.toBe(tr('importProfiles.field.allowSeoColumns'));
  });

  it('has no axe violations with the checkbox shown', async () => {
    renderDialog(profileFixture({ allowSeoColumns: true }));
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    const result = await axe.run(document.body, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});

describe('ImportProfilesSection — the SEO badge', () => {
  const profiles = [
    profileFixture(),
    profileFixture({ id: '22222222-2222-4222-8222-222222222202', name: 'Agency SEO rewrite', allowSeoColumns: true }),
  ];

  async function renderExpanded(language: 'en' | 'pl' = 'en'): Promise<void> {
    const user = userEvent.setup();
    render(wrap(<ImportProfilesSection profiles={profiles} loading={false} loadError={false} onChanged={vi.fn()} />, language));
    const bundle = language === 'pl' ? plBundle : enBundle;
    await user.click(screen.getByRole('button', { name: tr('importProfiles.title', bundle) }));
  }

  it('marks an opted-in profile with an SEO badge, named for a screen reader', async () => {
    await renderExpanded();
    const optedIn = screen.getByRole('row', { name: /Agency SEO rewrite/ });
    expect(within(optedIn).getByText(tr('importProfiles.seoBadge'))).not.toBeNull();
    expect(within(optedIn).getByText(tr('importProfiles.seoBadgeDescription')).className).toContain('sr-only');
    const plain = screen.getByRole('row', { name: /PIM nightly/ });
    expect(within(plain).queryByText(tr('importProfiles.seoBadge'))).toBeNull();
  });

  it('shows no badge while seo is not present', async () => {
    presence.seo = false;
    await renderExpanded();
    expect(screen.queryByText(tr('importProfiles.seoBadge'))).toBeNull();
    expect(screen.queryByText(tr('importProfiles.seoBadgeDescription'))).toBeNull();
  });

  it('names the badge in Polish', async () => {
    await renderExpanded('pl');
    expect(screen.getByText(tr('importProfiles.seoBadgeDescription', plBundle))).not.toBeNull();
  });
});
