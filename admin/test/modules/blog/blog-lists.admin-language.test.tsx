import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2602 — the blog's post and tag lists, its post and tag pickers and its
 * category tree name a record in the admin's language, which is any enabled
 * language, rather than in English first.
 */

const client = vi.hoisted(() => ({
  listPosts: vi.fn(),
  deletePost: vi.fn(),
  listTags: vi.fn(),
  createTag: vi.fn(),
  patchTag: vi.fn(),
  deleteTag: vi.fn(),
  getTagInboundReferences: vi.fn(),
  getCategoryTree: vi.fn(),
  applyCategoryTreeMoves: vi.fn(),
  deleteCategory: vi.fn(),
}));
vi.mock('../../../../packages/modules/blog/src/admin/api/blog-client', () => ({ blogClient: client }));

const { BlogPostListPage } = await import('../../../../packages/modules/blog/src/admin/pages/BlogPostListPage');
const { BlogTagListPage } = await import('../../../../packages/modules/blog/src/admin/pages/BlogTagListPage');
const { TagPicker } = await import('../../../../packages/modules/blog/src/admin/components/TagPicker');
const { RelatedPostsPicker } = await import('../../../../packages/modules/blog/src/admin/components/RelatedPostsPicker');
const { CategoryTreeNode } = await import('../../../../packages/modules/blog/src/admin/components/CategoryTreeNode');

const POST_ID = '00000000-0000-4000-8000-0000000000a1';
const OTHER_POST_ID = '00000000-0000-4000-8000-0000000000a2';
const TAG_ID = '00000000-0000-4000-8000-0000000000e1';
const OTHER_TAG_ID = '00000000-0000-4000-8000-0000000000e2';

const post = (id: string, name: Record<string, string>, slug: string): Record<string, unknown> => ({
  id,
  slug,
  name,
  status: 'published',
  active: true,
  languages: Object.keys(name),
  version: 1,
});
const tag = (id: string, name: Record<string, string>, code: string): Record<string, unknown> => ({
  id,
  code,
  name,
  description: null,
  version: 1,
});
const pagination = (totalItems: number): Record<string, number> => ({
  page: 1,
  perPage: 20,
  totalItems,
  totalPages: 1,
});

function renderInGerman(ui: ReactElement): ReturnType<typeof render> {
  return render(
    <TranslationProvider language="de" initialBundle={{}} initialFallbackBundle={{}}>
      {withSession(<MemoryRouter>{ui}</MemoryRouter>, {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['blog'] }),
      })}
    </TranslationProvider>,
  );
}

beforeEach(() => {
  for (const fn of Object.values(client)) fn.mockReset();
  client.listPosts.mockResolvedValue({
    data: [
      post(POST_ID, { 'en-US': 'Hello world', 'de-DE': 'Hallo Welt' }, 'hello'),
      post(OTHER_POST_ID, { 'es-ES': 'Hola' }, 'hola'),
    ],
    pagination: pagination(2),
  });
  client.listTags.mockResolvedValue({
    data: [tag(TAG_ID, { 'en-US': 'Comparison', 'de-DE': 'Vergleich' }, 'comparison'), tag(OTHER_TAG_ID, { 'es-ES': 'Guía' }, 'guide')],
    pagination: pagination(2),
  });
});

describe('blog lists — admin language (#2602)', () => {
  it('names the posts in German, and a post with no German or English name by the name it has', async () => {
    renderInGerman(<BlogPostListPage />);

    expect((await screen.findAllByText('Hallo Welt')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Hello world')).toHaveLength(0);
    expect(screen.getAllByText('Hola').length).toBeGreaterThan(0);
  });

  it('names the tags in German', async () => {
    renderInGerman(<BlogTagListPage />);

    expect((await screen.findAllByText('Vergleich')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Comparison')).toHaveLength(0);
  });

  it('names the attached and the offered tags in German in the tag picker', async () => {
    renderInGerman(<TagPicker value={[TAG_ID]} onChange={vi.fn()} />);

    expect((await screen.findAllByText('Vergleich')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Comparison')).toHaveLength(0);
    expect(screen.getAllByText('Guía').length).toBeGreaterThan(0);
  });

  it('names the related posts in German in the related-posts picker', async () => {
    renderInGerman(<RelatedPostsPicker value={[POST_ID]} selfId="00000000-0000-4000-8000-0000000000ff" onChange={vi.fn()} />);

    expect((await screen.findAllByText('Hallo Welt')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Hello world')).toHaveLength(0);
  });

  it('names a category in German in the category tree', () => {
    renderInGerman(
      <CategoryTreeNode
        node={{ id: 'c-1', slug: 'news', name: { 'en-US': 'News', 'de-DE': 'Neuigkeiten' }, children: [] } as never}
        depth={0}
        canMoveUp={false}
        canMoveDown={false}
        onMoveUp={vi.fn()}
        onMoveDown={vi.fn()}
        onAddChild={vi.fn()}
        onDelete={vi.fn()}
        canCreate
      />,
    );

    expect(screen.getByRole('link', { name: 'Neuigkeiten' })).toBeInTheDocument();
  });
});
