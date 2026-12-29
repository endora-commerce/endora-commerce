import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { pressOnCommit } from '../../helpers/press-on-commit';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter } from 'react-router-dom';
import type { EmailBranding, EmailBrandingField, PutEmailBrandingRequest } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import en from '../../../../packages/modules/transactional_emails/i18n/en.json';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import { contributions } from '../../../../packages/modules/transactional_emails/src/admin/index';
import { manifest } from '../../../../packages/modules/transactional_emails/src/manifest';

/**
 * Issue #1466 (UX audit CONTENT-08) — the e-mail branding screen.
 *
 * The branding service, its API and the `EmailLogo` block that reads it shipped
 * in feature 047; the panel to set them was imported by nothing, so the logo and
 * accent colour could not be reached. What is pinned here: the screen is
 * reachable (route, sidebar, palette — Principle XVI), it has one Save that
 * sends only what changed, and its edge states (read-only, no permission, load
 * failure, an unsaved scope switch) exist.
 */

const CHANNEL = { id: '4b1f0a2c-8e3d-4a7b-9c11-2f6d5e8a0b34', code: 'b2b-pl', name: { 'pl-PL': 'Hurt PL' } };
let permissions = ['transactional_emails:read', 'transactional_emails:write'];
const brandingFor = new Map<string | null, EmailBranding>();
const branding = vi.fn(async (salesChannelId: string | null): Promise<EmailBranding> => {
  const value = brandingFor.get(salesChannelId);
  if (!value) throw new Error('not found');
  return value;
});
const putBranding = vi.fn(
  async (salesChannelId: string | null, body: PutEmailBrandingRequest): Promise<EmailBranding> => {
    const current = brandingFor.get(salesChannelId)!;
    return {
      ...current,
      logoAssetId: body.logoAssetId ?? current.logoAssetId,
      accentColor: body.accentColor ?? current.accentColor,
    };
  },
);

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    useAuth: () => ({ hasPermission: (code: string) => permissions.includes(code) }),
    apiClient: { ...actual.apiClient, get: async () => ({ items: [CHANNEL] }) },
  };
});

const resetBranding = vi.fn(async (salesChannelId: string, fields: readonly EmailBrandingField[]): Promise<EmailBranding> => {
  const current = brandingFor.get(salesChannelId)!;
  const global = brandingFor.get(null)!;
  const next = { ...current };
  for (const field of fields) next[field] = global[field];
  return next;
});

vi.mock('../../../../packages/modules/transactional_emails/src/admin/api/transactional-emails-client', () => ({
  transactionalEmailsClient: {
    branding: (id: string | null) => branding(id),
    putBranding: (id: string | null, body: PutEmailBrandingRequest) => putBranding(id, body),
    resetBranding: (id: string, fields: readonly EmailBrandingField[]) => resetBranding(id, fields),
  },
}));

const { EmailBrandingPage } = await import(
  '../../../../packages/modules/transactional_emails/src/admin/pages/EmailBrandingPage'
);

function resolved(patch: Partial<EmailBranding>): EmailBranding {
  return {
    salesChannelId: null,
    logoAssetId: '',
    logoUrl: '',
    accentColor: '#1f2937',
    headerBlockCode: 'default_email_header',
    footerBlockCode: 'default_email_footer',
    source: 'global',
    ...patch,
  };
}

async function renderPage(): Promise<void> {
  renderWithI18n(
    <MemoryRouter>
      <Link to="/elsewhere">Leave</Link>
      <EmailBrandingPage />
    </MemoryRouter>,
    { transactional_emails: en, core },
  );
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: core['common.action.save'] });

async function pickAccent(hex: string): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: en['branding.accent'] }));
  await userEvent.click(screen.getByRole('button', { name: hex }));
}

beforeEach(() => {
  permissions = ['transactional_emails:read', 'transactional_emails:write'];
  brandingFor.clear();
  brandingFor.set(null, resolved({}));
  brandingFor.set(CHANNEL.id, resolved({ salesChannelId: CHANNEL.id, source: 'channel' }));
  branding.mockClear();
  putBranding.mockClear();
  resetBranding.mockClear();
});

describe('reachability (Principle XVI)', () => {
  it('declares the route, a sidebar entry and a palette action for /transactional-emails/branding', () => {
    const path = '/transactional-emails/branding';
    const route = contributions.routes?.find((r) => r.path === path);
    expect(route?.requiredPermission).toBe('transactional_emails:read');
    expect(contributions.nav?.some((n) => n.to === path && n.labelKey === 'nav.emailBranding.label')).toBe(true);
    const action = manifest.actions?.find((a) => a.targetRoute === path);
    expect(action?.requiredPermission).toBe('transactional_emails:read');
    expect(en[action!.labelKey as keyof typeof en]).toBe('Email branding');
  });
});

describe('EmailBrandingPage', () => {
  it('shows the logo and accent fields, with Save disabled until something changes', async () => {
    await renderPage();
    expect(await screen.findByRole('heading', { name: en['branding.title'] })).toBeTruthy();
    expect(await screen.findByRole('group', { name: en['branding.logo'] })).toBeTruthy();
    expect(screen.getByRole('group', { name: en['branding.accent'] })).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves only the field that changed, for the scope in view, and confirms it', async () => {
    await renderPage();
    await pickAccent('#ea580c');
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(saveButton());
    await waitFor(() => expect(putBranding).toHaveBeenCalledTimes(1));
    expect(putBranding).toHaveBeenCalledWith(null, { accentColor: '#ea580c' });
    expect(await screen.findByRole('status')).toHaveProperty('textContent', en['branding.saved']);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  // Issue #1499 (UX audit SALES-17, DEC-12 a): "Saved" is said beside Save, in
  // one always-mounted region, and not again in a success banner under the header.
  it('says "Saved" beside the Save button, with no success banner', async () => {
    await renderPage();
    await screen.findByRole('group', { name: en['branding.accent'] });
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    expect(region.parentElement?.contains(saveButton())).toBe(true);
    await pickAccent('#ea580c');
    await userEvent.click(saveButton());
    await waitFor(() => expect(region).toHaveTextContent(en['branding.saved']));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(document.querySelector('[data-slot="alert"][data-variant="success"]')).toBeNull();
  });

  // Issue #1606 — the question is the kit's unsaved-changes dialog (its buttons, Stay first),
  // worded for this screen: a scope switch says what it asks about.
  it('asks before switching scope with unsaved edits; Stay keeps them, Discard switches', async () => {
    await renderPage();
    await pickAccent('#ea580c');
    const scope = await screen.findByRole('combobox', { name: en['editor.scope'] });
    await screen.findByRole('option', { name: 'Hurt PL' });

    await userEvent.selectOptions(scope, CHANNEL.id);
    let dialog = await screen.findByRole('dialog', { name: en['branding.switchScope.title'] });
    expect(dialog).toHaveAccessibleDescription(en['branding.switchScope.message']);
    expect(document.activeElement).toBe(within(dialog).getByTestId('unsaved-changes-stay'));
    await userEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.stay'] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(branding).not.toHaveBeenCalledWith(CHANNEL.id);
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);

    await userEvent.selectOptions(scope, CHANNEL.id);
    dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.discard'] }));
    await waitFor(() => expect(branding).toHaveBeenCalledWith(CHANNEL.id));
    expect(putBranding).not.toHaveBeenCalled();
  });

  it('"Save and continue" writes the current scope, then loads the next one', async () => {
    await renderPage();
    await pickAccent('#ea580c');
    const scope = await screen.findByRole('combobox', { name: en['editor.scope'] });
    await screen.findByRole('option', { name: 'Hurt PL' });
    await userEvent.selectOptions(scope, CHANNEL.id);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.save'] }));
    await waitFor(() => expect(branding).toHaveBeenCalledWith(CHANNEL.id));
    expect(putBranding).toHaveBeenCalledWith(null, { accentColor: '#ea580c' });
  });

  it('leaving through an in-app link asks in the same dialog, never window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    await renderPage();
    await pickAccent('#ea580c');
    await userEvent.click(screen.getByRole('link', { name: 'Leave' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: en['branding.switchScope.title'] });
    expect(dialog).toHaveAccessibleDescription(core['form.unsavedChanges.body']);
    await userEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.save'] }));
    await waitFor(() => expect(putBranding).toHaveBeenCalledWith(null, { accentColor: '#ea580c' }));
    confirmSpy.mockRestore();
  });

  it('is read-only without the write permission: no Save, disabled controls, and it says why', async () => {
    permissions = ['transactional_emails:read'];
    await renderPage();
    expect(await screen.findByText(en['branding.readOnly'])).toBeTruthy();
    expect(screen.queryByRole('button', { name: core['common.action.save'] })).toBeNull();
    expect((await screen.findByRole('button', { name: en['branding.accent'] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('explains a missing read permission instead of rendering the form', async () => {
    permissions = [];
    await renderPage();
    expect(screen.getByText(en['branding.noPermission'])).toBeTruthy();
    expect(branding).not.toHaveBeenCalled();
  });

  it('offers a retry when the branding cannot be loaded', async () => {
    brandingFor.delete(null);
    await renderPage();
    expect(await screen.findByText(en['branding.loadError'], { exact: false })).toBeTruthy();
    brandingFor.set(null, resolved({}));
    await userEvent.click(screen.getByRole('button', { name: core['common.action.retry'] }));
    expect(await screen.findByRole('group', { name: en['branding.logo'] })).toBeTruthy();
  });

  // Issue #1588 — a channel that sets its own value can go back to inheriting
  // the all-channels one; the one Save removes the channel's value.
  describe('"Use all-channels value"', () => {
    async function openChannel(): Promise<void> {
      await renderPage();
      const scope = await screen.findByRole('combobox', { name: en['editor.scope'] });
      await screen.findByRole('option', { name: 'Hurt PL' });
      await userEvent.selectOptions(scope, CHANNEL.id);
      await waitFor(() => expect(branding).toHaveBeenCalledWith(CHANNEL.id));
    }

    beforeEach(() => {
      brandingFor.set(null, resolved({ accentColor: '#0a7e5c' }));
      brandingFor.set(CHANNEL.id, resolved({ salesChannelId: CHANNEL.id, source: 'channel', accentColor: '#c2410c' }));
    });

    it('is offered only for a field the channel sets differently, and never for all channels', async () => {
      await renderPage();
      await screen.findByRole('group', { name: en['branding.accent'] });
      expect(screen.queryByRole('button', { name: en['branding.inherit.action'] })).toBeNull();

      const scope = screen.getByRole('combobox', { name: en['editor.scope'] });
      await screen.findByRole('option', { name: 'Hurt PL' });
      await userEvent.selectOptions(scope, CHANNEL.id);
      const accent = await screen.findByRole('group', { name: en['branding.accent'] });
      expect(await within(accent).findByRole('button', { name: en['branding.inherit.action'] })).toBeTruthy();
      expect(within(accent).getByText(en['branding.inherit.overridden'])).toBeTruthy();
      const logo = screen.getByRole('group', { name: en['branding.logo'] });
      expect(within(logo).queryByRole('button', { name: en['branding.inherit.action'] })).toBeNull();
    });

    it('stages the all-channels value, and Save removes the channel override instead of copying it', async () => {
      await openChannel();
      const accent = await screen.findByRole('group', { name: en['branding.accent'] });
      expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
      await userEvent.click(await within(accent).findByRole('button', { name: en['branding.inherit.action'] }));

      expect(within(accent).queryByRole('button', { name: en['branding.inherit.action'] })).toBeNull();
      expect((saveButton() as HTMLButtonElement).disabled).toBe(false);
      // The control went with the click, so focus moves on to Save rather than to the page.
      expect(document.activeElement).toBe(saveButton());
      await userEvent.click(saveButton());

      await waitFor(() => expect(resetBranding).toHaveBeenCalledWith(CHANNEL.id, ['accentColor']));
      expect(putBranding).not.toHaveBeenCalled();
      expect(await screen.findByRole('status')).toHaveProperty('textContent', en['branding.saved']);
      expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
    });

    it('moves focus to Save when it is pressed as soon as the channel is read', async () => {
      await pressOnCommit({
        after: () => openChannel(),
        ready: () => screen.queryByRole('button', { name: en['branding.inherit.action'] }),
        then: () => expect(document.activeElement).toBe(saveButton()),
      });
    });

    it('is not offered without the write permission', async () => {
      permissions = ['transactional_emails:read'];
      await openChannel();
      await screen.findByRole('group', { name: en['branding.accent'] });
      expect(screen.queryByRole('button', { name: en['branding.inherit.action'] })).toBeNull();
    });
  });
});
