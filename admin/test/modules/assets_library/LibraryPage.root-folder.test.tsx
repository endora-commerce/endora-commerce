import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { en, renderDrawer } from './drawer-fixtures';

/** The root row of the folder tree: two controls side by side, never one button inside another. */

const client = vi.hoisted(() => ({ listFolders: vi.fn(), listAssets: vi.fn() }));
vi.mock('../../../../packages/modules/assets_library/src/admin/api/assets-library-client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, assetsLibraryClient: client };
});

const { LibraryPage } = await import('../../../../packages/modules/assets_library/src/admin/pages/LibraryPage');

beforeEach(() => {
  client.listFolders.mockResolvedValue([]);
  client.listAssets.mockResolvedValue({ data: [], nextCursor: null });
});

afterEach(() => vi.clearAllMocks());

describe('LibraryPage — the root row', () => {
  it('has a named button for a new folder beside the one that selects the root', async () => {
    const { container } = renderDrawer(<LibraryPage />, ['assets.read', 'assets.write']);
    const create = await screen.findByRole('button', { name: en('folders.newFolder') });
    expect(container.querySelector('button button')).toBeNull();
    await userEvent.setup().click(create);
    expect(screen.getByPlaceholderText(en('folders.namePlaceholder'))).toBeInTheDocument();
  });
});
