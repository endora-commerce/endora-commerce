import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3238 — the page builder's block action bar in a read-only editor.
 *
 * The row bar's *Column layout*, *Add column and fit row* and *Add full-width column*, and a
 * content slider's *Add slide* and *Remove slide*, change the canvas with Puck's own `dispatch`,
 * which Puck's read-only permissions do not reach. A read-only editor therefore offers none of
 * them; an editable one keeps them. The slider's page navigation changes nothing and stays.
 */

const ROW_ID = 'row-1';
const SLIDER_ID = 'slider-1';

let target: { type: string; id: string } | null = null;

const items: Record<string, { type: string; props: Record<string, unknown> }> = {
  [ROW_ID]: { type: 'cms.Row', props: { id: ROW_ID } },
  [SLIDER_ID]: { type: 'cms.ContentSlider', props: { id: SLIDER_ID, layout: 'grid' } },
};

const puckState = {
  dispatch: vi.fn(),
  selectedItem: null,
  config: { components: { 'cms.Row': { label: 'Row' } } },
  getItemById: (id: string) => items[id],
  getSelectorForId: () => undefined,
  getParentById: () => undefined,
  appState: { data: { root: { props: {} }, content: [], zones: {} } },
};

vi.mock('@endora-commerce/page-builder-core/editor', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-core/editor')>(
    '@endora-commerce/page-builder-core/editor',
  );
  return {
    ...actual,
    usePageBuilderPuck: (selector: (state: typeof puckState) => unknown) => selector(puckState),
  };
});

vi.mock('@endora-commerce/page-builder-admin', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/page-builder-admin')>(
    '@endora-commerce/page-builder-admin',
  );
  return { ...actual, useActionBarTarget: () => target };
});

vi.mock('@puckeditor/core', async () => {
  const actual = await vi.importActual<typeof import('@puckeditor/core')>('@puckeditor/core');
  return { ...actual, useGetPuck: () => () => ({ appState: puckState.appState }) };
});

const { PageBuilderActionBar } = await import(
  '../../../../packages/modules/cms/src/admin/components/PageBuilderActionBar'
);

const CORE = {
  core: {
    'pageBuilder.rowActions.layout': 'Column layout',
    'pageBuilder.rowActions.addColumnFit': 'Add column and fit row',
    'pageBuilder.rowActions.addColumnFull': 'Add full-width column',
    'pageBuilder.slides.remove': 'Remove slide',
  },
  cms: { 'pageBuilder.carousel.addSlide.label': 'Add slide' },
};

function renderBar(options: { label: string; readOnly?: boolean; children?: ReactNode }): void {
  renderWithI18n(
    <PageBuilderActionBar
      label={options.label}
      parentAction={null}
      {...(options.readOnly === undefined ? {} : { readOnly: options.readOnly })}
    >
      {options.children ?? null}
    </PageBuilderActionBar>,
    CORE,
  );
}

const ROW_ACTIONS = ['Column layout', 'Add column and fit row', 'Add full-width column'];
const SLIDE_ACTIONS = ['Add slide', 'Remove slide'];

describe('the page builder action bar in a read-only editor (issue #3238)', () => {
  it('offers a row no layout or add-column action', () => {
    target = { type: 'cms.Row', id: ROW_ID };
    renderBar({ label: 'Row', readOnly: true });
    for (const name of ROW_ACTIONS) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('offers them in an editable editor, the default', () => {
    target = { type: 'cms.Row', id: ROW_ID };
    renderBar({ label: 'Row' });
    for (const name of ROW_ACTIONS) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('offers a content slider no add or remove slide action', () => {
    target = { type: 'cms.ContentSlider', id: SLIDER_ID };
    renderBar({ label: 'Content slider', readOnly: true });
    for (const name of SLIDE_ACTIONS) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('offers them on an editable content slider', () => {
    target = { type: 'cms.ContentSlider', id: SLIDER_ID };
    renderBar({ label: 'Content slider' });
    for (const name of SLIDE_ACTIONS) expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0);
  });
});
