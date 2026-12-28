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
import { PageEditor } from '../../../../packages/modules/cms/src/admin/editors/PageEditor';

/**
 * Issue #3134 — an administrator with `cms.read` and no `cms.write` opens a CMS
 * page read-only: the screen says why, nothing can be changed, and neither
 * Save nor Publish is offered. With `cms.write` the editor is unchanged.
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
  name: 'Stored page',
  slug: 'stored-page',
  status: 'draft',
  active: true,
  description: null,
  metaTitle: null,
  metaDescription: null,
  metaKeywords: null,
  salesChannelIds: ['channel-1'],
  languages: ['en-US'],
  version: 1,
  content: { languages: {} },
};

function renderPage(permissions: string[]): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/cms/pages/entity-1']}>
        <Routes>
          <Route path="/cms/pages/:id" element={<PageEditor />} />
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
    if (path === '/api/v1/admin/cms/pages/entity-1') return Promise.resolve({ data: stored } as never);
    if (path === '/api/v1/admin/cms/pages/reserved-segments') return Promise.resolve({ data: { segments: [] } } as never);
    return Promise.reject(new Error(`unstubbed read: ${path}`));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PageEditor without the permission to edit CMS content (#3134)', () => {
  it('says why it is read-only, offers no Save and no Publish, and locks the fields', async () => {
    renderPage(['cms.read', 'assets.read']);
    expect(await screen.findByText(copy('pageEditor.readOnly'))).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Stored page')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: copy('common.save') })).toBeNull();
    expect(screen.queryByRole('button', { name: copy('common.publish') })).toBeNull();
    const settings = screen.getByRole('complementary');
    for (const field of within(settings).getAllByRole('textbox')) expect(field).toBeDisabled();
    for (const box of within(settings).getAllByRole('checkbox')) expect(box).toBeDisabled();
    expect(canvasProps).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: true }));
  });

  it('is unchanged with the permission', async () => {
    renderPage(['cms.read', 'cms.write', 'assets.read']);
    expect(await screen.findByDisplayValue('Stored page')).toBeInTheDocument();
    expect(screen.queryByText(copy('pageEditor.readOnly'))).toBeNull();
    expect(screen.getByRole('button', { name: copy('common.save') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy('common.publish') })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Stored page')).toBeEnabled();
    expect(canvasProps).toHaveBeenLastCalledWith(expect.objectContaining({ readOnly: false }));
  });
});
