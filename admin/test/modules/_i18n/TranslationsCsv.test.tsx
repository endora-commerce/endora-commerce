import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import {
  adminSession,
  everyDeclaredModule,
  modulePresence,
  renderWithSession,
} from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { CHANNEL_ID, LANGUAGES, SUMMARY, messageRow, pluralRow } from './fixtures';

/**
 * Spec 206 WP-9 (#2425), T092 (FR-070, US10) — CSV export and import on
 * Settings → Translations. The export downloads the list as it is filtered on
 * the screen, for the language being edited; the import checks the file first
 * (a dry run), shows the counts and every refused row, and writes only when the
 * operator confirms a file with no error.
 */

const listSpy = vi.fn();
const importSpy = vi.fn();

vi.mock('../../../../packages/modules/_i18n/src/admin/api', () => ({
  listTranslations: (...a: unknown[]) => listSpy(...a),
  getTranslationEntry: vi.fn(),
  getTranslationSummary: async () => SUMMARY,
  listTranslationLanguages: async () => LANGUAGES,
  listModuleNames: async () => new Map([['quote_requests', 'Quote requests']]),
  listSalesChannelNames: async () => new Map([[CHANNEL_ID, 'B2B']]),
  listTranslationScopeChannels: async () => [],
  putTranslationOverride: vi.fn(),
  deleteTranslationOverride: vi.fn(),
  reviewTranslationOverride: vi.fn(),
  deleteTranslationOrphan: vi.fn(),
  importTranslationsCsv: (...a: unknown[]) => importSpy(...a),
}));

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    SalesChannelPicker: (props: { value: string | null; onChange: (id: string | null) => void; ariaLabel?: string }) => (
      <input
        aria-label={props.ariaLabel}
        value={props.value ?? ''}
        onChange={(e): void => props.onChange(e.target.value === '' ? null : e.target.value)}
      />
    ),
  };
});

const { TranslationsPage } = await import('../../../../packages/modules/_i18n/src/admin/pages/TranslationsPage');

const EN = shippedCoreBundle('en');

function renderPage(permissions: readonly string[] = ['translations:read', 'translations:write']): ReturnType<typeof renderWithSession> {
  return renderWithSession(
    <MemoryRouter initialEntries={['/settings/translations']}>
      <TranslationsPage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions }),
      presence: modulePresence({ present: everyDeclaredModule() }),
      bundle: EN,
    },
  );
}

const CLEAN = {
  dryRun: true,
  applied: false,
  rowsRead: 12,
  overridesChanged: 3,
  overridesUnchanged: 2,
  rowsWithErrors: 0,
  findings: [{ row: 5, code: 'PLACEHOLDER_OMITTED', severity: 'warning', namespace: 'quote_requests', key: 'greeting', language: 'pl', form: 'other', placeholder: 'name' }],
};

const FAULTY = {
  ...CLEAN,
  overridesChanged: 1,
  rowsWithErrors: 2,
  findings: [
    { row: 3, code: 'KEY_UNKNOWN', severity: 'error', namespace: 'quote_requests', key: 'no.such.key', language: 'pl' },
    { row: 7, code: 'PLACEHOLDER_UNKNOWN', severity: 'error', namespace: 'carts', key: 'minicart.item_count', language: 'pl', form: 'few', placeholder: 'secret' },
  ],
};

async function chooseFile(text = 'surface,namespace\n'): Promise<HTMLElement> {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import translations from CSV' });
  const input = within(dialog).getByLabelText('CSV file');
  fireEvent.change(input, { target: { files: [new File([text], 'translations-pl.csv', { type: 'text/csv' })] } });
  return dialog;
}

describe('Settings → Translations — CSV export and import (spec 206 WP-9)', () => {
  beforeEach(() => {
    listSpy.mockReset();
    importSpy.mockReset();
    listSpy.mockResolvedValue({ items: [messageRow(), pluralRow()], total: 2, page: 1, pageSize: 25 });
  });

  describe('export', () => {
    it('downloads the list as filtered on the screen, for the language being edited', async () => {
      renderPage(['translations:read']);
      const link = (await screen.findByRole('link', { name: 'Export CSV' })) as HTMLAnchorElement;
      expect(link.hasAttribute('download')).toBe(true);
      const url = new URL(link.href);
      expect(url.pathname).toBe('/api/v1/admin/i18n/translations/export.csv');
      await waitFor(() => expect(new URL((screen.getByRole('link', { name: 'Export CSV' }) as HTMLAnchorElement).href).searchParams.get('languages')).toBe('pl'));

      fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'status:base_changed' } });
      fireEvent.change(screen.getByLabelText('Scope'), { target: { value: CHANNEL_ID } });
      await waitFor(() => {
        const params = new URL((screen.getByRole('link', { name: 'Export CSV' }) as HTMLAnchorElement).href).searchParams;
        expect(params.get('filter')).toBe('status:base_changed');
        expect(params.get('scope')).toBe(CHANNEL_ID);
        expect(params.get('surface')).toBe('platform');
        expect(params.has('page')).toBe(false);
      });
    });

    it('offers no import to a reader without translations:write', async () => {
      renderPage(['translations:read']);
      await screen.findByRole('link', { name: 'Export CSV' });
      expect(screen.queryByRole('button', { name: 'Import CSV' })).toBeNull();
    });
  });

  describe('import', () => {
    it('checks the file first and shows the counts; nothing is written until the operator confirms', async () => {
      importSpy.mockResolvedValue(CLEAN);
      const dialog = await chooseFile('surface,namespace,key\n');
      await waitFor(() => expect(importSpy).toHaveBeenCalledWith('surface,namespace,key\n', { dryRun: true }));
      expect(await within(dialog).findByText('Rows read')).toBeTruthy();
      const counts = within(dialog).getByRole('list', { name: 'Check result' });
      expect(within(counts).getByText('12')).toBeTruthy();
      expect(within(counts).getByText('3')).toBeTruthy();
      // A warning is shown and does not block.
      expect(within(dialog).getByText(/\{name\} is not used/)).toBeTruthy();
      expect(importSpy).toHaveBeenCalledTimes(1);

      importSpy.mockResolvedValue({ ...CLEAN, dryRun: false, applied: true });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Import 3 texts' }));
      await waitFor(() => expect(importSpy).toHaveBeenLastCalledWith('surface,namespace,key\n', { dryRun: false }));
      expect(await within(dialog).findByText('3 texts imported.')).toBeTruthy();
      // The list is read again.
      await waitFor(() => expect(listSpy.mock.calls.length).toBeGreaterThan(1));
    });

    it('lists every refused row with its row number, key, language, form and reason, and does not offer to import', async () => {
      importSpy.mockResolvedValue(FAULTY);
      const dialog = await chooseFile();
      const table = await within(dialog).findByRole('table', { name: 'Problems found in the file' });
      const rows = within(table).getAllByRole('row');
      expect(rows).toHaveLength(3);
      expect(within(rows[1]!).getByText('3')).toBeTruthy();
      expect(within(rows[1]!).getByText('no.such.key')).toBeTruthy();
      expect(within(rows[1]!).getByText(/no such key/i)).toBeTruthy();
      expect(within(rows[2]!).getByText('Few')).toBeTruthy();
      expect(within(rows[2]!).getByText(/\{secret\}/)).toBeTruthy();
      expect(within(dialog).getByText(/Nothing is imported until every error is fixed/)).toBeTruthy();
      expect(within(dialog).queryByRole('button', { name: /^Import \d/ })).toBeNull();
    });

    it('shows the findings of a real run refused because the texts changed meanwhile', async () => {
      importSpy.mockResolvedValueOnce(CLEAN).mockRejectedValueOnce(
        new ApiError(422, {
          error: {
            code: 'TRANSLATION_OVERRIDE_INVALID',
            message: 'refused',
            details: { findings: [{ row: 4, code: 'VERSION_CONFLICT', severity: 'error', key: 'actions.submit.label', language: 'pl' }] },
          },
        }),
      );
      const dialog = await chooseFile();
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Import 3 texts' }));
      const table = await within(dialog).findByRole('table', { name: 'Problems found in the file' });
      expect(within(table).getByText(/changed since the file was exported/)).toBeTruthy();
    });

    it('refuses a file over 5 MB before sending it', async () => {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
      const dialog = await screen.findByRole('dialog', { name: 'Import translations from CSV' });
      const big = new File(['x'], 'big.csv', { type: 'text/csv' });
      Object.defineProperty(big, 'size', { value: 5 * 1024 * 1024 + 1 });
      fireEvent.change(within(dialog).getByLabelText('CSV file'), { target: { files: [big] } });
      expect(await within(dialog).findByText(/larger than 5 MB/)).toBeTruthy();
      expect(importSpy).not.toHaveBeenCalled();
    });

    it('names the column and the scope of each problem', async () => {
      importSpy.mockResolvedValue({
        ...FAULTY,
        findings: [
          { row: 3, code: 'KEY_UNKNOWN', severity: 'error', namespace: 'quote_requests', key: 'no.such.key', language: 'pl', column: 'key', salesChannelId: null },
          { row: 4, code: 'EMPTY', severity: 'error', namespace: 'carts', key: 'minicart.title', language: 'pl', form: 'other', column: 'override', salesChannelId: CHANNEL_ID },
        ],
      });
      const dialog = await chooseFile();
      const table = await within(dialog).findByRole('table', { name: 'Problems found in the file' });
      expect(within(table).getByRole('columnheader', { name: 'Column' })).toBeTruthy();
      expect(within(table).getByRole('columnheader', { name: 'Scope' })).toBeTruthy();
      const rows = within(table).getAllByRole('row');
      expect(within(rows[1]!).getByText('Whole instance')).toBeTruthy();
      expect(within(rows[1]!).getByText('key')).toBeTruthy();
      expect(within(rows[2]!).getByText('B2B')).toBeTruthy();
      expect(within(rows[2]!).getByText('override')).toBeTruthy();
    });

    it('tells the operator to save the file as UTF-8 when the server finds bytes it cannot read', async () => {
      importSpy.mockRejectedValue(
        new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'encoding', details: { code: 'csv_encoding' } } }),
      );
      const dialog = await chooseFile();
      expect(await within(dialog).findByText(/save the file as UTF-8/i)).toBeTruthy();
    });

    it('tells the operator to split a file with too many rows', async () => {
      importSpy.mockRejectedValue(
        new ApiError(413, { error: { code: 'VALIDATION_FAILED', message: 'rows', details: { code: 'csv_too_many_rows', maxRows: 5000 } } }),
      );
      const dialog = await chooseFile();
      expect(await within(dialog).findByText(/more than 5,000 texts.*split/i)).toBeTruthy();
    });

    it('says a comma or a semicolon must separate the columns when the header is not found', async () => {
      importSpy.mockRejectedValue(
        new ApiError(400, {
          error: { code: 'VALIDATION_FAILED', message: 'columns', details: { code: 'csv_columns_missing', columns: ['key', 'override'] } },
        }),
      );
      const dialog = await chooseFile();
      expect(await within(dialog).findByText(/key, override.*comma or a semicolon/i)).toBeTruthy();
    });

    it('says which surfaces a file may name, now that storefront texts import too', async () => {
      importSpy.mockResolvedValue({
        ...FAULTY,
        findings: [{ row: 2, code: 'SURFACE_UNSUPPORTED', severity: 'error', key: 'x', language: 'pl', column: 'surface', salesChannelId: null }],
      });
      const dialog = await chooseFile();
      const table = await within(dialog).findByRole('table', { name: 'Problems found in the file' });
      expect(within(table).getByText(/platform or storefront/)).toBeTruthy();
    });

    it('has no axe violations with a report open', async () => {
      importSpy.mockResolvedValue(FAULTY);
      const dialog = await chooseFile();
      await within(dialog).findByRole('table', { name: 'Problems found in the file' });
      await expectNoAxeViolations(dialog);
    });
  });
});
