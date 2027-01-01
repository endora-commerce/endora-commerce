import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Data } from '@puckeditor/core';
import type { ReactNode } from 'react';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import newsletterEn from '../../../../packages/modules/newsletter/i18n/en.json';
import newsletterPl from '../../../../packages/modules/newsletter/i18n/pl.json';

/** Issue #1623: a canvas template belongs to the content language the editor chose. */
const saveTemplate = vi.fn();
const loadTemplate = vi.fn();
const get = vi.fn();
const listBlocks = vi.fn();
const getBlock = vi.fn();
const getAutomation = vi.fn();
const createAutomation = vi.fn();
const updateAutomation = vi.fn();
const paneProps = vi.fn();
const canvas: Data = { root: { props: {} }, content: [] };

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    useAuth: () => ({ hasPermission: () => true }),
    apiClient: { get: (url: string) => get(url) },
  };
});

vi.mock('@endora-commerce/page-builder-admin/email', () => ({
  emailEmbedsIn: () => ({ blocks: {}, templates: {} }),
  previewNode: () => null,
  EmailEditorPane: (props: {
    previewLanguage?: string | null;
    onSaveAsTemplate?: (meta: { name: string; code: string }, data: Data) => Promise<void>;
    onResolveTemplateLayout?: (id: string) => Promise<Data>;
  }): ReactNode => {
    paneProps(props);
    return (
      <div>
        <button type="button" onClick={() => void props.onSaveAsTemplate?.({ name: 'Polish template', code: 'polish' }, canvas)}>
          Save canvas as template
        </button>
        <button type="button" onClick={() => void props.onResolveTemplateLayout?.('template-1')}>
          Apply template
        </button>
      </div>
    );
  },
  EmailSubjectWithVariables: ({ id, value }: { id: string; value: string }): ReactNode => (
    <input id={id} value={value} readOnly />
  ),
  EmailVariablesProvider: ({ children }: { children: ReactNode }): ReactNode => <>{children}</>,
  listEmailTemplatesForApply: async () => [],
  loadEmailTemplateCanvas: (...args: unknown[]) => loadTemplate(...args),
  saveCanvasAsEmailTemplate: (...args: unknown[]) => saveTemplate(...args),
  mergeEmailVariables: () => [],
}));

vi.mock('../../../../packages/modules/newsletter/src/admin/api/newsletter-client', () => ({
  newsletterClient: {
    listBlocks: () => listBlocks(),
    getBlock: (id: string) => getBlock(id),
    listTags: async () => ({ items: [] }),
    listCustomFields: async () => ({ items: [] }),
    getAutomation: (id: string) => getAutomation(id),
    createAutomation: (body: unknown) => createAutomation(body),
    updateAutomation: (id: string, body: unknown) => updateAutomation(id, body),
  },
}));

const { BlocksPage } = await import('../../../../packages/modules/newsletter/src/admin/pages/BlocksPage');
const { AutomationBuilder } = await import('../../../../packages/modules/newsletter/src/admin/pages/AutomationBuilder');

const BLOCK = { id: 'block-1', code: 'footer', name: 'Footer', content: canvas, active: true, isSystem: false, version: 1 };
const AUTOMATION = {
  id: 'automation-1', name: 'Welcome', status: 'draft', triggerType: 'all', triggerTagIds: [],
  language: 'pl-PL', reentryPolicy: 'once', runs: { active: 0, completed: 0, cancelled: 0, expired: 0 }, steps: [{ type: 'send', subject: 'Hello', content: canvas }], version: 1,
};
const bundle = {
  ...passthroughBundle('newsletter', [...Object.keys(newsletterEn), 'emailBlocks.field.language', 'automation.field.language']),
  ...passthroughBundle('core', [
    'common.action.save', 'common.action.cancel', 'common.action.edit', 'common.action.delete',
    'common.state.loading', 'form.unsavedChanges.hint',
  ]),
};

const CHANNELS = { data: [{ id: 'channel-1', code: 'shop', name: { en: 'Shop' }, active: true, systemDefault: true }] };

beforeEach(() => {
  get.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v1/admin/sales-channels?')) {
      return { items: [{ code: 'shop', defaultLanguage: 'en-US' }], total: 1 };
    }
    if (url === '/api/v1/admin/sales-channels/shop') return { languages: ['en-US', 'pl-PL'] };
    if (url === '/api/v1/admin/newsletter/sales-channels') return CHANNELS;
    throw new Error(`Unexpected GET ${url}`);
  });
  listBlocks.mockReset().mockResolvedValue({ items: [BLOCK] });
  getBlock.mockReset().mockResolvedValue(BLOCK);
  getAutomation.mockReset().mockResolvedValue(AUTOMATION);
  createAutomation.mockReset().mockImplementation(async (body: Record<string, unknown>) => ({ ...AUTOMATION, ...body }));
  updateAutomation.mockReset().mockImplementation(async (_id: string, body: Record<string, unknown>) => ({ ...AUTOMATION, ...body }));
  saveTemplate.mockReset().mockResolvedValue(undefined);
  loadTemplate.mockReset().mockResolvedValue(canvas);
  paneProps.mockReset();
});

afterEach(() => vi.restoreAllMocks());

function renderBlocks(): void {
  renderWithI18n(<BlocksPage />, bundle);
}

function renderAutomation(path: string): void {
  renderWithI18n(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/newsletter/automations/:id" element={<AutomationBuilder />} />
      </Routes>
    </MemoryRouter>,
    bundle,
  );
}

async function chooseLanguage(field: string, language: string): Promise<void> {
  const select = await screen.findByRole('combobox', { name: field });
  await waitFor(() => expect(select).toHaveTextContent(language));
  await userEvent.selectOptions(select, language);
}

async function saveAndApplyTemplate(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: 'Save canvas as template' }));
  await waitFor(() => expect(saveTemplate).toHaveBeenCalledTimes(1));
  await userEvent.click(screen.getByRole('button', { name: 'Apply template' }));
  await waitFor(() => expect(loadTemplate).toHaveBeenCalledTimes(1));
  expect(saveTemplate).toHaveBeenCalledWith(expect.objectContaining({
    data: canvas, languages: ['pl-PL'], activeLanguage: 'pl-PL',
  }));
  expect(loadTemplate).toHaveBeenCalledWith('template-1', 'pl-PL');
  expect(paneProps).toHaveBeenLastCalledWith(expect.objectContaining({ previewLanguage: 'pl-PL' }));
}

describe('newsletter e-mail template locale (#1623)', () => {
  it('ships labels for the new language choices in both admin languages', () => {
    for (const dictionary of [newsletterEn, newsletterPl] as Record<string, string>[]) {
      expect(dictionary['emailBlocks.field.language']).toBeTruthy();
      expect(dictionary['automation.field.language']).toBeTruthy();
    }
  });

  it('a new block can save, apply and preview a template in the chosen Polish content language', async () => {
    renderBlocks();
    await screen.findByText('Footer');
    await userEvent.click(screen.getByRole('button', { name: 'emailBlocks.new.title' }));
    await chooseLanguage('emailBlocks.field.language', 'pl-PL');
    await saveAndApplyTemplate();
  });

  it('an existing block can save, apply and preview a template in Polish', async () => {
    renderBlocks();
    await screen.findByText('Footer');
    await userEvent.click(screen.getByRole('button', { name: 'common.action.edit' }));
    await screen.findByDisplayValue('Footer');
    await chooseLanguage('emailBlocks.field.language', 'pl-PL');
    await saveAndApplyTemplate();
  });

  it('an existing Polish automation uses its stored language even when the admin is in English', async () => {
    renderAutomation('/newsletter/automations/automation-1');
    await screen.findByDisplayValue('Welcome');
    await saveAndApplyTemplate();
  });

  it('keeps English as the default for a new automation until another language is chosen', async () => {
    renderAutomation('/newsletter/automations/new');
    await userEvent.click(screen.getByRole('button', { name: 'Save canvas as template' }));
    await waitFor(() => expect(saveTemplate).toHaveBeenCalledWith(expect.objectContaining({
      languages: ['en-US'], activeLanguage: 'en-US',
    })));
    await userEvent.click(screen.getByRole('button', { name: 'Apply template' }));
    await waitFor(() => expect(loadTemplate).toHaveBeenCalledWith('template-1', 'en-US'));
  });

  it('a new automation can select Polish, save its record, and save and apply its canvas in Polish', async () => {
    renderAutomation('/newsletter/automations/new');
    await chooseLanguage('automation.field.language', 'pl-PL');
    await saveAndApplyTemplate();
    await userEvent.click(screen.getByRole('button', { name: 'common.action.save' }));
    await waitFor(() => expect(createAutomation).toHaveBeenCalledWith(expect.objectContaining({ language: 'pl-PL' })));
  });

  it('changing an existing automation to Polish marks it unsaved and persists that language', async () => {
    getAutomation.mockResolvedValue({ ...AUTOMATION, language: 'en-US' });
    renderAutomation('/newsletter/automations/automation-1');
    await screen.findByDisplayValue('Welcome');
    await chooseLanguage('automation.field.language', 'pl-PL');
    expect(screen.getByTestId('unsaved-changes-hint')).toHaveTextContent('form.unsavedChanges.hint');
    await saveAndApplyTemplate();
    await userEvent.click(screen.getByRole('button', { name: 'common.action.save' }));
    await waitFor(() => expect(updateAutomation).toHaveBeenCalledWith('automation-1', expect.objectContaining({ language: 'pl-PL' })));
  });

  it('uses the same selected language for every send step in an automation', async () => {
    getAutomation.mockResolvedValue({
      ...AUTOMATION,
      steps: [AUTOMATION.steps[0], { type: 'wait', days: 1 }, { type: 'send', subject: 'Again', content: canvas }],
    });
    renderAutomation('/newsletter/automations/automation-1');
    await screen.findByDisplayValue('Welcome');
    const saveButtons = screen.getAllByRole('button', { name: 'Save canvas as template' });
    const applyButtons = screen.getAllByRole('button', { name: 'Apply template' });
    expect(saveButtons).toHaveLength(2);
    for (let index = 0; index < saveButtons.length; index++) {
      await userEvent.click(saveButtons[index]!);
      await userEvent.click(applyButtons[index]!);
    }
    await waitFor(() => expect(saveTemplate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(loadTemplate).toHaveBeenCalledTimes(2));
    for (const [input] of saveTemplate.mock.calls) {
      expect(input).toEqual(expect.objectContaining({ languages: ['pl-PL'], activeLanguage: 'pl-PL' }));
    }
    for (const [, language] of loadTemplate.mock.calls) expect(language).toBe('pl-PL');
  });

  it('keeps an existing automation language when the channel no longer offers it', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/sales-channels?')) {
        return { items: [{ code: 'shop', defaultLanguage: 'en-US' }] };
      }
      if (url === '/api/v1/admin/sales-channels/shop') return { languages: ['en-US'] };
      if (url === '/api/v1/admin/newsletter/sales-channels') return CHANNELS;
    throw new Error(`Unexpected GET ${url}`);
    });
    renderAutomation('/newsletter/automations/automation-1');
    await screen.findByDisplayValue('Welcome');
    const select = await screen.findByRole('combobox', { name: 'automation.field.language' });
    await waitFor(() => expect(select).toHaveValue('pl-PL'));
    await saveAndApplyTemplate();
  });

  it('does not silently switch an existing Polish automation to English if the channel list fails', async () => {
    get.mockRejectedValue(new Error('channels unavailable'));
    renderAutomation('/newsletter/automations/automation-1');
    await screen.findByDisplayValue('Welcome');
    await saveAndApplyTemplate();
  });
});
