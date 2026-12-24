import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/218-filter-landing-pages/` T034 (research R-6, `contracts/admin-api.md` §6) — `cms`
 * contributes its Page Builder canvas to the filter landing page editor, as it does to the
 * category and product content screens: `filter_landing_pages` owns the two documents of a
 * version and their one save; `cms` is switchable and owns the canvas.
 *
 * The **declaration** is asserted through the package's own `contributions` mounted in the real
 * `<AdminZone>`; the **wrapper** is driven from source with the canvas stubbed.
 */

const editorProps: Array<Record<string, unknown>> = [];
const apiCalls: unknown[] = [];

vi.mock('../../../../packages/modules/cms/src/admin/components/PageBuilderEditor', () => ({
  PageBuilderEditor: (props: { data: unknown; contentKey?: string; onChange: (data: unknown) => void }) => {
    editorProps.push(props);
    return (
      <div data-testid="page-builder">
        <span data-testid="page-builder-data">{JSON.stringify(props.data)}</span>
        <button
          type="button"
          onClick={(): void => props.onChange({ root: { props: {} }, content: [{ type: 'cms.Text', props: { id: 't' } }] })}
        >
          canvas-edit
        </button>
      </div>
    );
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const record = (...args: unknown[]): Promise<never> => {
    apiCalls.push(args);
    return Promise.reject(new Error('the contribution must not call an API'));
  };
  return { ...actual, apiClient: { get: record, post: record, put: record, patch: record, delete: record } };
});

const cms = await import('@endora-commerce/mod-cms/admin');
const { FilterLandingPageContentEditor } = await import('../../../../packages/modules/cms/src/admin/zones/FilterLandingPageContentEditor');

const PAGE_ID = '55555555-5555-4555-8555-555555555501';
const REGISTRY = [{ moduleId: 'cms', contributions: cms.contributions }];

function mountZone(options: { readonly permissions?: readonly string[]; readonly present?: boolean }): HTMLElement {
  const { container } = render(
    withSession(
      <MemoryRouter initialEntries={['/x']}>
        <div data-testid="host">
          <AdminZone
            name="filter_landing_page.content.editor"
            props={{ landingPageId: PAGE_ID, slot: 'intro', language: 'en-US', data: null, onChange: () => {} }}
          />
        </div>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: [...(options.permissions ?? ['cms.read'])] }),
        presence: options.present === false ? modulePresence({ absent: ['cms'] }) : modulePresence({ present: ['cms'] }),
        contributions: REGISTRY,
      },
    ),
  );
  return container;
}

describe('cms contributes the filter landing page content editor (218 T034)', () => {
  beforeEach(() => {
    editorProps.length = 0;
    apiCalls.length = 0;
  });

  it('declares one contribution to the zone, gated on the CMS read code', () => {
    const zones = (cms.contributions.zones ?? []).filter((zone) => zone.zone === 'filter_landing_page.content.editor');
    expect(zones).toHaveLength(1);
    expect(zones[0]?.requiredPermission).toBe('cms.read');
    expect(zones[0]?.match).toBeUndefined();
    expect(typeof zones[0]?.component).toBe('function');
  });

  it('contributes nothing while the module is switched off, or without the read code', async () => {
    for (const container of [mountZone({ present: false }), mountZone({ permissions: ['filter_landing_pages:write'] })]) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(container.querySelector('[data-testid="host"]')?.innerHTML).toBe('');
    }
  });

  it('seeds the canvas, keys it per page, slot and language, and offers Translate', async () => {
    const stored = { root: { props: {} }, content: [{ type: 'cms.RichContent', props: { id: 'a' } }] };
    const onChange = vi.fn();
    render(<FilterLandingPageContentEditor landingPageId={PAGE_ID} slot="footer" language="pl-PL" data={stored} onChange={onChange} />);

    expect(screen.getByTestId('page-builder-data').textContent).toBe(JSON.stringify(stored));
    expect(editorProps[0]?.['contentKey']).toBe(`filter_landing_page:${PAGE_ID}:footer:pl-PL`);
    expect(editorProps[0]?.['activeLanguage']).toBe('pl-PL');
    expect(editorProps[0]?.['resource']).toEqual({ type: 'filter_landing_page', id: PAGE_ID });
    // The full palette, as on a category's page content.
    expect(editorProps[0]?.['context']).toBeUndefined();

    fireEvent.click(screen.getByText('canvas-edit'));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ content: [{ type: 'cms.Text' }] });
    // The host saves; the contribution never does.
    expect(apiCalls).toEqual([]);
  });

  it('opens an empty document while the page is being created, keyed as new', () => {
    render(<FilterLandingPageContentEditor landingPageId={null} slot="intro" language="en-US" data={null} onChange={() => {}} />);
    expect(screen.getByTestId('page-builder-data').textContent).toBe(JSON.stringify({ root: { props: {} }, content: [] }));
    expect(editorProps[0]?.['contentKey']).toBe('filter_landing_page:new:intro:en-US');
    expect(editorProps[0]?.['resource']).toEqual({ type: 'filter_landing_page', id: null });
  });
});
