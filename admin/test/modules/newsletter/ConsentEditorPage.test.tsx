import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { InlineRichText, NewsletterConsentDefinition } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * `specs/196-newsletter-consents/` T029 — the consent editor (FR-001, FR-021,
 * FR-025): the code is editable only when creating; the default language's
 * text comes first and is required; each language has its own rich-text
 * editor; no channel chosen means every channel; a new consent can be
 * prefilled from router state; leaving unsaved work asks; a refusal is shown
 * where the operator is.
 */

installOffsetParentShim();

const perms = vi.hoisted(() => ({ granted: ['newsletter:read', 'newsletter:write'] as string[] }));
const get = vi.hoisted(() => vi.fn());

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    useAuth: () => ({ hasPermission: (code: string) => perms.granted.includes(code) }),
    apiClient: { ...actual.apiClient, get: (url: string) => get(url) },
  };
});

/** The TipTap editor is the page builder's, under its own tests; a textarea stands in. */
vi.mock('@endora-commerce/cms-components/components/InlineRichTextEditor', () => ({
  InlineRichTextEditor: ({
    value,
    onChange,
    label,
    readOnly,
  }: {
    value: InlineRichText | null | undefined;
    onChange: (doc: InlineRichText) => void;
    label: string;
    readOnly?: boolean;
  }): ReactElement => (
    <textarea
      aria-label={label}
      readOnly={readOnly}
      value={value ? (value.content[0].content ?? []).map((n) => ('text' in n ? n.text : '')).join('') : ''}
      onChange={(e) =>
        onChange({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: e.target.value }] }] })
      }
    />
  ),
}));

const client = vi.hoisted(() => ({
  listConsents: vi.fn(),
  getConsent: vi.fn(),
  createConsent: vi.fn(),
  updateConsent: vi.fn(),
}));
vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({ newsletterClient: client }));

const { ConsentEditorPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/ConsentEditorPage');

function doc(text: string): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

const EXISTING: NewsletterConsentDefinition = {
  id: 'id-p',
  code: 'privacy_policy',
  type: 'privacy',
  texts: { 'en-US': doc('I have read the policy.') },
  required: true,
  active: true,
  position: 1,
  salesChannelIds: [],
  reviewed: true,
  granted: false,
  untranslatedLanguages: ['pl-PL'],
  version: 3,
  createdAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};

const own = shippedModuleBundle('newsletter', 'en').newsletter as Record<string, string>;
const core = shippedCoreBundle('en').core as Record<string, string>;
function key(k: string, params: Record<string, string | number> = {}): string {
  const value = own[k];
  if (!value) throw new Error(`newsletter/i18n/en.json carries no "${k}"`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
}

function mount(path: string, state?: unknown): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[state === undefined ? path : { pathname: path, state }]}>
      <Routes>
        <Route path="/newsletter/consents/new" element={<ConsentEditorPage />} />
        <Route path="/newsletter/consents/:id" element={<ConsentEditorPage />} />
        <Route path="/newsletter/consents" element={<p>Consent list</p>} />
      </Routes>
    </MemoryRouter>,
    { ...shippedModuleBundle('newsletter', 'en'), ...shippedCoreBundle('en') },
  );
}

beforeEach(() => {
  perms.granted = ['newsletter:read', 'newsletter:write'];
  get.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/newsletter/sales-channels') {
      return { data: [{ id: 'c1', code: 'b2c', name: { 'en-US': 'Shop' }, active: true }] };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  client.listConsents.mockReset().mockResolvedValue({ items: [EXISTING], defaultLanguage: 'en-US', languages: ['pl-PL', 'en-US'] });
  client.getConsent.mockReset().mockResolvedValue(EXISTING);
  client.createConsent.mockReset().mockResolvedValue({ ...EXISTING, id: 'id-new', code: 'terms_of_sale', version: 1 });
  client.updateConsent.mockReset().mockResolvedValue({ ...EXISTING, version: 4 });
});

afterEach(() => {
  cleanup();
});

describe('ConsentEditorPage (T029)', () => {
  it('creates a consent: code editable, the default language first and required, every channel by default', async () => {
    mount('/newsletter/consents/new');
    expect(screen.getByRole('heading', { level: 1, name: key('consents.new') })).toBeInTheDocument();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([key('consents.text.defaultTab', { language: 'en-US' }), 'pl-PL']);
    expect(await screen.findByText(core['methodSalesChannels.helpAll']!)).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox', { name: key('consents.field.code') }), 'terms_of_sale');
    fireEvent.change(screen.getByRole('combobox', { name: key('consents.field.type') }), { target: { value: 'terms' } });
    await userEvent.click(screen.getByRole('checkbox', { name: key('consents.field.required') }));

    // Saving without the default language's text is refused before anything is sent.
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    expect(await screen.findByText(key('consents.text.missingDefault', { language: 'en-US' }))).toBeInTheDocument();
    expect(client.createConsent).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: key('consents.field.text', { language: 'en-US' }) }), {
      target: { value: 'I accept the terms.' },
    });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    await waitFor(() =>
      expect(client.createConsent).toHaveBeenCalledWith({
        code: 'terms_of_sale',
        type: 'terms',
        texts: { 'en-US': doc('I accept the terms.') },
        required: true,
        active: true,
        salesChannelIds: [],
      }),
    );
  });

  it('prefills the default-language text from router state (FR-021)', async () => {
    mount('/newsletter/consents/new', { prefillText: doc('Legacy block label') });
    expect(
      await screen.findByRole('textbox', { name: key('consents.field.text', { language: 'en-US' }) }),
    ).toHaveValue('Legacy block label');
    expect(screen.getByText(key('consents.prefilled'))).toBeInTheDocument();
  });

  it('edits a consent: the code cannot change and the save carries the version', async () => {
    mount('/newsletter/consents/id-p');
    const code = await screen.findByRole('textbox', { name: key('consents.field.code') });
    await waitFor(() => expect(code).toHaveValue('privacy_policy'));
    expect(code).toHaveAttribute('readonly');

    await userEvent.click(screen.getByRole('tab', { name: 'pl-PL' }));
    fireEvent.change(screen.getByRole('textbox', { name: key('consents.field.text', { language: 'pl-PL' }) }), {
      target: { value: 'Zapoznałem się.' },
    });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    await waitFor(() =>
      expect(client.updateConsent).toHaveBeenCalledWith('id-p', {
        expectedVersion: 3,
        type: 'privacy',
        texts: { 'en-US': doc('I have read the policy.'), 'pl-PL': doc('Zapoznałem się.') },
        required: true,
        active: true,
        salesChannelIds: [],
      }),
    );
  });

  it('shows a refusal in place', async () => {
    client.createConsent.mockRejectedValue(
      new ApiError(409, {
        error: { code: 'NEWSLETTER_CONSENT_CODE_TAKEN', message: 'A consent with the code "privacy_policy" already exists.' },
      } as never),
    );
    mount('/newsletter/consents/new');
    await screen.findAllByRole('tab');
    await userEvent.type(screen.getByRole('textbox', { name: key('consents.field.code') }), 'privacy_policy');
    fireEvent.change(screen.getByRole('textbox', { name: key('consents.field.text', { language: 'en-US' }) }), {
      target: { value: 'x' },
    });
    await userEvent.click(screen.getByRole('button', { name: core['common.action.save']! }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A consent with the code "privacy_policy" already exists.');
  });

  it('asks before leaving unsaved changes', async () => {
    mount('/newsletter/consents/id-p');
    await waitFor(() => expect(screen.getByRole('textbox', { name: key('consents.field.code') })).toHaveValue('privacy_policy'));
    expect(screen.getByTestId('unsaved-changes-hint').textContent).toBe('');
    await userEvent.click(screen.getByRole('checkbox', { name: key('consents.field.active') }));
    expect(screen.getByTestId('unsaved-changes-hint').textContent).toBe(core['form.unsavedChanges.hint']);
    await userEvent.click(screen.getByRole('link', { name: new RegExp(key('consents.back')) }));
    const dialog = screen.getByRole('dialog', { name: core['form.unsavedChanges.title']! });
    await userEvent.click(within(dialog).getByRole('button', { name: core['form.unsavedChanges.stay']! }));
    expect(screen.queryByText('Consent list')).toBeNull();
  });

  it('shows the seeded default as not yet reviewed', async () => {
    client.getConsent.mockResolvedValue({ ...EXISTING, reviewed: false });
    mount('/newsletter/consents/id-p');
    expect(await screen.findByText(key('consents.notReviewedNotice'))).toBeInTheDocument();
  });

  it('lets a read-only operator look but not save', async () => {
    perms.granted = ['newsletter:read'];
    mount('/newsletter/consents/id-p');
    await waitFor(() => expect(screen.getByRole('textbox', { name: key('consents.field.code') })).toHaveValue('privacy_policy'));
    expect(screen.queryByRole('button', { name: core['common.action.save']! })).toBeNull();
    expect(screen.getByRole('checkbox', { name: key('consents.field.required') })).toBeDisabled();
  });
});
