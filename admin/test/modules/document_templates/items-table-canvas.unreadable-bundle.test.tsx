import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import type { DocumentCollectionDetail } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, renderWithSession } from '../../helpers/render-with-session';
import documentTemplatesEn from '../../../../packages/modules/document_templates/i18n/en.json';
import { DocumentCollectionsProvider } from '../../../../packages/modules/document_templates/src/admin/blocks/items-table/collections-context';
import { ItemsTableCanvas } from '../../../../packages/modules/document_templates/src/admin/blocks/items-table/canvas';

/**
 * Issue #2582 (the #2727 review) — the Line items table's own texts on the
 * canvas stay the layout language's built-in wording until that language's
 * bundle has answered. A bundle that cannot be read therefore never leaves a
 * Polish layout's canvas in English while its PDF prints Polish.
 *
 * Its own file: `useTranslationIn` keeps one read per language for the whole
 * session, so a Polish read another test made would answer here.
 */

const LINES: DocumentCollectionDetail = {
  key: 'lines',
  labelKey: 'documentTypes.quoteRequest.collections.lines',
  ownerModule: 'quote_requests',
  fields: [
    { path: 'row.number', label: 'No.', valueKind: 'number', group: 'line', audience: 'customer', defaultFormat: { decimals: 0 } },
    { path: 'productName', label: 'Product', valueKind: 'text', group: 'line', audience: 'customer' },
  ],
  summaryFields: [],
  sampleItems: [
    { values: { 'row.number': { kind: 'number', value: 1 }, productName: { kind: 'text', value: 'Bolt' } } },
    { values: { 'row.number': { kind: 'number', value: 2 }, productName: { kind: 'text', value: 'Nut' } } },
  ],
  sampleSummary: {},
  sampleSections: [
    { key: 'g1', kind: 'group', label: 'Hall A', itemIndexes: [0], summary: {} },
    { key: 'ungrouped', kind: 'ungrouped', label: null, itemIndexes: [1], summary: {} },
  ],
  sampleDividers: [],
};

const column = (id: string, field: string) => ({
  id,
  field,
  label: '',
  width: 'auto',
  align: 'auto',
  format: {},
  emptyText: '',
  visibleWhen: { op: 'always' },
});

afterEach(() => vi.unstubAllGlobals());

describe('the Line items table canvas while its layout’s bundle is unreadable (issue #2582)', () => {
  it('a Polish layout draws the built-in Polish heading and count, not English', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'down' } }), { status: 503 }));
    vi.stubGlobal('fetch', fetchSpy);
    const { container } = renderWithSession(
      <StrictMode>
        <DocumentCollectionsProvider value={[LINES]} language="pl-PL">
          <ItemsTableCanvas columns={[column('c1', 'row.number'), column('c2', 'productName')]} grouping={null} totals={[]} />
        </DocumentCollectionsProvider>
      </StrictMode>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: everyDeclaredModule() }),
        bundle: { document_templates: documentTemplatesEn as Record<string, string> },
      },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchSpy).toHaveBeenCalled();
    const rows = Array.from(container.querySelectorAll('tbody')[0]!.querySelectorAll('tr')).map((tr) =>
      Array.from(tr.querySelectorAll('th,td')).map((cell) => cell.textContent),
    );
    expect(rows[0]).toEqual(['Hall A · 1 pozycja']);
    expect(rows[2]).toEqual(['Pozostałe pozycje · 1 pozycja']);
  });
});
