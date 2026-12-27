import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { withLocalStorage } from '../../helpers/with-local-storage';
import { withViewportWidth } from '../../helpers/with-viewport-width';
import { BlockEditor } from '../../../../packages/modules/cms/src/admin/editors/BlockEditor';
import { TemplateEditor } from '../../../../packages/modules/cms/src/admin/editors/TemplateEditor';

/**
 * Issue #3201 — the CMS block and template editors follow the page editor (#3134): an
 * administrator with `cms.read` and no `cms.write` opens them read-only. The screen says why,
 * the settings and the canvas are locked, and no Save is offered. With `cms.write` each editor is
 * unchanged.
 */
const canvasProps = vi.fn<(props: { readOnly?: boolean }) => void>();
vi.mock('../../../../packages/modules/cms/src/admin/components/PageBuilderEditor', () => ({
  PageBuilderEditor: (props: { readOnly?: boolean }): ReactElement => {
    canvasProps(props);
    return <div data-testid="canvas-stub">canvas</div>;
  },
}));

function bundleOf(pkg: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${pkg}/i18n/en.json`), 'utf8')) as Record<string, string>;
}
const en = bundleOf('cms');
const coreEn = bundleOf('_i18n');

/** The shipped English copy for `key` — a missing key fails here, by name. */
function copy(key: string): string {
  const value = en[key];
  if (!value) throw new Error(`cms/i18n/en.json carries no "${key}"`);
  return value;
}

const channel = { id: 'channel-1', code: 'web', name: { 'en-US': 'Web store' }, active: true, defaultLanguage: 'en-US' };
const stored = {
  id: 'entity-1',
  name: 'Stored record',
  code: 'stored-record',
  active: true,
  description: 'Kept as it is',
  salesChannelIds: ['channel-1'],
  languages: ['en-US'],
  version: 1,
  content: { languages: {} },
};

const editors = [
  { kind: 'block', path: '/cms/blocks', api: '/api/v1/admin/cms/blocks', Editor: BlockEditor, notice: 'blockEditor.readOnly' },
  { kind: 'template', path: '/cms/templates', api: '/api/v1/admin/cms/templates', Editor: TemplateEditor, notice: 'templateEditor.readOnly' },
] as const;

type EditorCase = (typeof editors)[number];

function renderEditor(editor: EditorCase, permissions: string[]): void {
  const { Editor } = editor;
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`${editor.path}/entity-1`]}>
        <Routes>
          <Route path={`${editor.path}/:id`} element={<Editor />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    { cms: en, core: coreEn },
  );
}

beforeEach(() => {
  withLocalStorage();
  withViewportWidth(1920);
  canvasProps.mockReset();
  vi.spyOn(apiClient, 'get').mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/sales-channels?')) {
      return Promise.resolve({ items: [channel], page: 1, pageSize: 100, total: 1 } as never);
    }
    if (path.startsWith('/api/v1/admin/sales-channels/')) {
      return Promise.resolve({ ...channel, languages: ['en-US'] } as never);
    }
    for (const editor of editors) {
      if (path === `${editor.api}/entity-1`) return Promise.resolve({ data: stored } as never);
    }
    return Promise.reject(new Error(`unstubbed read: ${path}`));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(editors)('the CMS $kind editor without the permission to edit CMS content (#3201)', (editor) => {
  it('says why it is read-only, offers no Save, and locks the settings and the canvas', async () => {
    renderEditor(editor, ['cms.read', 'assets.read']);
    expect(await screen.findByText(copy(editor.notice))).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Stored record')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy('common.save') })).toBeNull();
    const settings = screen.getByRole('complementary');
    for (const field of within(settings).getAllByRole('textbox')) expect(field).toBeDisabled();
    for (const box of within(settings).queryAllByRole('checkbox')) expect(box).toBeDisabled();
    expect(canvasProps).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true }));
  });

  it('is unchanged with the permission', async () => {
    renderEditor(editor, ['cms.read', 'cms.write', 'assets.read']);
    expect(await screen.findByDisplayValue('Stored record')).toBeInTheDocument();
    expect(screen.queryByText(copy(editor.notice))).toBeNull();
    expect(screen.getByRole('button', { name: copy('common.save') })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Stored record')).toBeEnabled();
    expect(canvasProps).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: false }));
  });
});
