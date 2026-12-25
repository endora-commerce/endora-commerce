import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentType, ReactNode } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3135 — both action bars knew a row by the English word *Row*, so an
 * admin in Polish, whose row is a *Wiersz*, never got the column actions.
 */

const state = vi.hoisted(() => ({ type: 'cms.Row', labels: {} as Record<string, { label: string }> }));

vi.mock('@endora-commerce/page-builder-core/editor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePageBuilderPuck: (selector: (s: unknown) => unknown) =>
    selector({
      config: { components: state.labels },
      dispatch: vi.fn(),
      getItemById: () => undefined,
      getParentById: () => undefined,
      getSelectorForId: () => undefined,
      appState: { ui: {} },
      selectedItem: { type: state.type, props: { id: 'row-1' } },
    }),
}));

const { PageBuilderActionBar } = await import('../../../../packages/modules/cms/src/admin/components/PageBuilderActionBar');
const { EmailBuilderActionBar } = await import('../../../../packages/page-builder-admin/src/email/EmailBuilderActionBar');

type Bar = ComponentType<{ label?: string; children: ReactNode; parentAction: ReactNode }>;

const core = JSON.parse(readFileSync(resolve(process.cwd(), '../packages/modules/_i18n/i18n/pl.json'), 'utf8')) as Record<string, string>;

function mount(Bar: Bar, type: string, label: string): void {
  state.type = type;
  state.labels = { 'cms.Row': { label: 'Wiersz' }, 'transactional_emails.EmailRow': { label: 'Wiersz' } };
  renderWithI18n(<Bar label={label} parentAction={null}>{null}</Bar>, { core }, { language: 'pl' });
}

afterEach(cleanup);

describe.each([
  ['page', PageBuilderActionBar as Bar, 'cms.Row', '12 kolumn'],
  ['e-mail', EmailBuilderActionBar as Bar, 'transactional_emails.EmailRow', '6 kolumn'],
])('the action bar of a row in the %s builder', (_, Bar, type, widest) => {
  it('offers the column actions under a translated block name', () => {
    mount(Bar, type, 'Wiersz');
    fireEvent.click(screen.getByTitle('Układ kolumn'));
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['1 kolumna', '2 kolumny', '5 kolumn', widest]),
    );
  });

  it('offers none on the bar of another block', () => {
    mount(Bar, type, 'Tekst');
    expect(screen.queryByTitle('Układ kolumn')).toBeNull();
  });
});
