import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { withLocalStorage } from '../../helpers/with-local-storage';
import { withViewportWidth } from '../../helpers/with-viewport-width';
import blog from '../../../../packages/modules/blog/i18n/en.json';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import { BlogPostEditor } from '../../../../packages/modules/blog/src/admin/pages/BlogPostEditor';
import { BlogCategoryEditor } from '../../../../packages/modules/blog/src/admin/pages/BlogCategoryEditor';

vi.mock('@endora-commerce/mod-cms/admin-ui', () => ({ PageBuilderEditor: (): ReactElement => <div /> }));

beforeEach(() => {
  withLocalStorage();
  withViewportWidth(1920);
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [], data: [], pagination: { page: 1, perPage: 50, totalPages: 1, totalItems: 0 } } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Issue #3869 — a new post or category starts in the language the administrator works in. */
describe('the content language of a new blog entry', () => {
  it.each([
    ['post', 'pl', 'pl-PL', <BlogPostEditor key="p" />],
    ['post', 'en', 'en-US', <BlogPostEditor key="p" />],
    ['category', 'pl', 'pl-PL', <BlogCategoryEditor key="c" />],
    ['category', 'en', 'en-US', <BlogCategoryEditor key="c" />],
  ] as const)('a %s in a panel in %s starts in %s', async (_kind, language, expected, editor) => {
    renderWithI18n(
      <MemoryRouter initialEntries={['/new']}>
        <Routes>
          <Route path="/:id" element={editor} />
        </Routes>
      </MemoryRouter>,
      { blog, core },
      { language },
    );
    expect((await screen.findAllByText(new RegExp(expected))).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(new RegExp(expected === 'en-US' ? 'pl-PL' : 'en-US'))).toHaveLength(0);
  });
});
