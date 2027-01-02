import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const fields = {
  title: { type: 'text' },
  width: { type: 'select', metadata: { responsive: true } },
};

vi.mock('./use-page-builder-puck.js', () => ({
  usePageBuilderPuck: (selector: (state: unknown) => unknown) =>
    selector({
      selectedItem: { type: 'acme.Banner', props: { id: 'banner-1' } },
      config: { components: { 'acme.Banner': { fields } } },
    }),
}));
vi.mock('./field-tabs.js', async () => ({
  ...(await vi.importActual<typeof import('./field-tabs.js')>('./field-tabs.js')),
  componentHasResponsiveFields: () => true,
  fieldTabForName: (name: string) => (name === 'width' ? 'responsive' : 'general'),
}));

const { createPageBuilderEditorPlugin } = await import('./page-builder-plugin.js');
const { setStoredSettingsTab } = await import('./settings-tab-store.js');

const Field = ({ fieldName }: { fieldName: string }): ReactElement => <input name={fieldName} />;
const AllFields = ({ all }: { all: Record<string, ReactElement> }): ReactElement => <section>{Object.values(all)}</section>;

const named = { title: <Field key="title" fieldName="title" />, width: <Field key="width" fieldName="width" /> };

/** The two shapes in which Puck hands the `fields` override the fields of the selected block. */
const SHAPES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ['up to 0.23: one child per field', { children: Object.values(named) }],
  ['from 0.24: one child that holds them all, and the fields by name', { children: <AllFields all={named} />, fields: named }],
];

describe.each(SHAPES)('the settings panel, fields given as %s (#2327)', (_shape, props) => {
  const panel = (): string =>
    renderToStaticMarkup(
      createElement(createPageBuilderEditorPlugin().overrides!.fields as ComponentType<Record<string, unknown>>, {
        isLoading: false,
        ...props,
      }),
    );

  beforeEach(() => setStoredSettingsTab('banner-1', 'general'));
  afterEach(() => setStoredSettingsTab('banner-1', 'general'));

  it('wraps every field once and hides those of another tab', () => {
    const html = panel();
    expect(html).toContain('<div data-pb-field="title"><input name="title"/></div>');
    expect(html).toContain('<div data-pb-field="width" hidden=""><input name="width"/></div>');
    expect(html.match(/<input /g)).toHaveLength(2);
  });

  it('shows the fields of the tab that is open', () => {
    setStoredSettingsTab('banner-1', 'responsive');
    const html = panel();
    expect(html).toContain('<div data-pb-field="title" hidden="">');
    expect(html).toContain('<div data-pb-field="width"><input name="width"/></div>');
  });
});
