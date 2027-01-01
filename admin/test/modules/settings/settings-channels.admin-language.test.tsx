import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2602 — the Settings screen's channel context names a sales channel in
 * the admin's language, which is any enabled language, rather than in English
 * first.
 */

const channelsGetSpy = vi.fn(async () => ({
  items: [
    { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store', 'de-DE': 'Webshop' } },
    { id: 'ch-2', code: 'es', name: { 'es-ES': 'Tienda' } },
  ],
}));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return { ...actual, apiClient: { ...actual.apiClient, get: channelsGetSpy } };
});

vi.mock('../../../../packages/modules/settings/src/admin/api/settings-client', () => ({
  settingsClient: { list: vi.fn(async () => ({ groups: [] })) },
}));

const { adminSession, modulePresence, withSession } = await import('../../helpers/render-with-session');
const { SettingsPage } = await import('../../../../packages/modules/settings/src/admin/pages/SettingsPage');

describe('SettingsPage — admin language (#2602)', () => {
  it('names the sales channels in German in the channel context', async () => {
    render(
      <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
        <MemoryRouter>
          {withSession(<SettingsPage />, {
            session: adminSession({ permissions: ['*'] }),
            presence: modulePresence({ present: ['settings'] }),
          })}
        </MemoryRouter>
      </TranslationProvider>,
    );

    expect(await screen.findByRole('option', { name: 'Webshop (web)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Web store (web)' })).toBeNull();
    expect(screen.getByRole('option', { name: 'Tienda (es)' })).toBeInTheDocument();
  });
});
