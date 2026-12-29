import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { en, renderDrawer } from './drawer-fixtures';

/**
 * Issue #3838 — on a phone the details of an asset open under every asset of the folder. The page
 * brings them to the reader, and closing them leads back to the asset.
 */
const ID = '00000000-0000-4000-8000-0000000000a1';
const client = vi.hoisted(() => ({ listFolders: vi.fn(), listAssets: vi.fn(), getAsset: vi.fn() }));
vi.mock('../../../../packages/modules/assets_library/src/admin/api/assets-library-client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, assetsLibraryClient: { ...(actual.assetsLibraryClient as object), ...client } };
});

const { LibraryPage } = await import('../../../../packages/modules/assets_library/src/admin/pages/LibraryPage');
const scrolled = vi.fn();

function width(wide: boolean): void {
  vi.stubGlobal('matchMedia', () => ({ matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

beforeEach(() => {
  client.listFolders.mockResolvedValue([]);
  client.listAssets.mockResolvedValue({
    data: [{ id: ID, filename: 'logo.pdf', label: null, mimeType: 'application/pdf', visibility: 'public', sizeBytes: 10, url: '/x' }],
    nextCursor: null,
  });
  client.getAsset.mockReturnValue(new Promise(() => undefined));
  Element.prototype.scrollIntoView = scrolled;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('LibraryPage — the details of an asset', () => {
  it('are scrolled to and focused where the page is one column', async () => {
    width(false);
    renderDrawer(<LibraryPage />, ['assets.read']);
    await userEvent.setup().click(await screen.findByRole('button', { name: /logo\.pdf/ }));
    const region = screen.getByRole('region', { name: en('detail.title') });
    await waitFor(() => expect(region).toHaveFocus());
    expect(scrolled.mock.contexts).toContain(region);
  });

  it('stay beside the assets on a wide screen, and take no focus', async () => {
    width(true);
    renderDrawer(<LibraryPage />, ['assets.read']);
    const asset = await screen.findByRole('button', { name: /logo\.pdf/ });
    await userEvent.setup().click(asset);
    expect(screen.getByRole('region', { name: en('detail.title') })).toBeInTheDocument();
    expect(asset).toHaveFocus();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('name the visibility in the list in words', async () => {
    width(true);
    renderDrawer(<LibraryPage />, ['assets.read']);
    expect(await screen.findByRole('button', { name: new RegExp(en('visibility.public')) })).toBeInTheDocument();
  });
});
