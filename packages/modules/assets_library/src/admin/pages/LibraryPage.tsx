// Library page — feature 013 / US2 / T069.
// Three-pane Magento-2-Media-Gallery–style layout: folder tree + asset grid
// + per-asset detail drawer. Inline upload affordance per current folder.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, Input, PageHeader } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { AssetUploader, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { toAbsoluteAssetUrl } from '@endora-commerce/admin-kit/lib';
import { FolderTree } from '../components/FolderTree.js';
import { AssetDetailDrawer } from '../components/AssetDetailDrawer.js';
import { assetVisibilityLabels } from '../lib/labels.js';
import {
  assetsLibraryClient,
  type AssetFolder,
  type AssetSummary,
} from '../api/assets-library-client.js';

/** Below Tailwind's `lg` the folders, the assets and the details are one column. */
function isStacked(): boolean {
  return typeof window.matchMedia === 'function' && !window.matchMedia('(min-width: 1024px)').matches;
}

export function LibraryPage(): ReactNode {
  const t = useTranslation('assets_library');
  const tc = useTranslation('core');
  const { confirm, confirmDialog } = useConfirmDialog();
  const [folders, setFolders] = useState<AssetFolder[]>([]);
  const [folderId, setFolderId] = useState<string | null>(null); // null = Unsorted (root)
  const [items, setItems] = useState<AssetSummary[]>([]);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  const PAGE_SIZE = 60;

  const loadFolders = useCallback(async (): Promise<void> => {
    try {
      setFolders(await assetsLibraryClient.listFolders());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Debounce the search box so each keystroke does not fire a request; the
  // actual filtering is done server-side (see loadFirstPage), so the search
  // covers every asset in the folder, not only the ones already loaded.
  useEffect(() => {
    const h = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(h);
  }, [q]);

  // First page — replaces the list. Runs on folder change or a new search.
  const loadFirstPage = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const out = await assetsLibraryClient.listAssets({
        folderId,
        ...(debouncedQ ? { q: debouncedQ } : {}),
        limit: PAGE_SIZE,
      });
      setItems(out.data);
      setCursor(out.nextCursor);
      setHasMore(out.nextCursor !== null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [folderId, debouncedQ]);

  // Next page — appends, keyed off the server cursor.
  const loadMore = useCallback(async (): Promise<void> => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const out = await assetsLibraryClient.listAssets({
        folderId,
        ...(debouncedQ ? { q: debouncedQ } : {}),
        cursor,
        limit: PAGE_SIZE,
      });
      setItems((prev) => [...prev, ...out.data]);
      setCursor(out.nextCursor);
      setHasMore(out.nextCursor !== null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [folderId, debouncedQ, cursor, loadingMore]);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);
  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  // Infinite scroll — auto-load the next page when the sentinel scrolls into
  // view. The "Load more" button remains as an explicit fallback.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) void loadMore();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);

  // Backwards-compatible alias — child callbacks call loadItems() to refresh.
  const loadItems = loadFirstPage;

  const onCreateFolder = async (parentId: string | null, name: string): Promise<void> => {
    try {
      await assetsLibraryClient.createFolder({ parentId, name });
      await loadFolders();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onRenameFolder = async (id: string, name: string): Promise<void> => {
    try {
      await assetsLibraryClient.patchFolder(id, { name });
      await loadFolders();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const onDeleteFolder = async (id: string): Promise<void> => {
    try {
      // Name the files whose shareable links live in this folder (owner ruling
      // S4). The contents move to the parent, links and all; a count that
      // cannot be read leaves the plain confirmation.
      let permalinked = 0;
      try {
        permalinked = await assetsLibraryClient.countFolderPermalinks(id);
      } catch {
        permalinked = 0;
      }
      const choice = await confirm({
        message: (
          <>
            <p>{t('folders.deleteConfirm')}</p>
            {permalinked > 0 ? <p className="mt-2">{t('folders.permalinkNotice', { count: permalinked })}</p> : null}
          </>
        ),
        confirmLabel: tc('common.action.delete'),
        destructive: true,
      });
      if (!choice) return;
      const out = await assetsLibraryClient.deleteFolder(id, {
        ifNonEmpty: 'moveContentsToParent',
      });
      setInfo(t('folders.removed', { id: out.deletedFolderId }));
      if (folderId === id) setFolderId(null);
      await loadFolders();
      await loadItems();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Issue #3838 — below `lg` the three cards are one column, and the details
  // used to open under every asset of the folder. They stand above the assets
  // there (under them, reaching the end of the list loads more of it and pushes
  // them away), are brought to the reader, and closing them leads back.
  useEffect(() => {
    if (!selected || !isStacked()) return;
    detailRef.current?.scrollIntoView({ block: 'start' });
    detailRef.current?.focus({ preventScroll: true });
  }, [selected]);

  const closeDetail = (): void => {
    const opener = selected ? document.querySelector<HTMLElement>(`[data-asset-id="${selected}"]`) : null;
    setSelected(null);
    if (isStacked()) opener?.focus();
  };

  return (
    <div className="space-y-4">
      <PageHeader title={t('page.title')} />

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {info ? (
        <Alert live="polite">
          <AlertDescription>{info}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Folder tree */}
        <Card className="-order-2 min-w-0 lg:order-none lg:col-span-3">
          <CardHeader>
            <CardTitle>{t('folders.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            <FolderTree
              folders={folders}
              selectedId={folderId}
              onSelect={setFolderId}
              onCreate={onCreateFolder}
              onRename={onRenameFolder}
              onDelete={onDeleteFolder}
            />
          </CardContent>
        </Card>

        {/* Grid */}
        <Card className={selected ? 'min-w-0 lg:col-span-6' : 'min-w-0 lg:col-span-9'}>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle>{t('assets.title')}</CardTitle>
            <div className="flex min-w-0 items-center gap-2">
              <Input
                value={q}
                onChange={(e): void => setQ(e.target.value)}
                onKeyDown={(e): void => {
                  if (e.key === 'Enter') setDebouncedQ(q);
                }}
                placeholder={t('assets.searchPlaceholder')}
                className="w-64 min-w-0"
              />
              <Button type="button" variant="outline" size="sm" onClick={(): void => setDebouncedQ(q)}>
                {t('common.search')}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <AssetUploader
              defaults={{ folderId }}
              triggerLabel={t('uploader.triggerCurrentFolder')}
              onUploaded={(): void => {
                void loadItems();
              }}
            />

            {loading ? (
              <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('assets.emptyFolder')}
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {items.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    data-asset-id={a.id}
                    className={`group overflow-hidden rounded-md border bg-muted/30 p-2 text-left transition hover:border-primary ${
                      selected === a.id ? 'border-primary ring-2 ring-primary/30' : ''
                    }`}
                    onClick={() => setSelected(a.id)}
                  >
                    {a.mimeType.startsWith('image/') ? (
                      // eslint-disable-next-line jsx-a11y/alt-text
                      <img
                        src={toAbsoluteAssetUrl(a.url)}
                        loading="lazy"
                        className="aspect-square w-full rounded object-cover"
                      />
                    ) : (
                      <div className="flex aspect-square w-full items-center justify-center rounded bg-muted text-xs text-muted-foreground">
                        {a.mimeType}
                      </div>
                    )}
                    <div className="mt-1 truncate text-xs">{a.label ?? a.filename}</div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {assetVisibilityLabels.label(t, a.visibility)} · {Number(a.sizeBytes)}B
                    </div>
                  </button>
                ))}
              </div>
            )}

            {!loading && hasMore ? (
              <div ref={sentinelRef} className="flex justify-center pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loadingMore}
                  onClick={(): void => void loadMore()}
                >
                  {loadingMore ? t('common.loading') : t('assets.loadMore')}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {selected ? (
          <div
            ref={detailRef}
            role="region"
            aria-label={t('detail.title')}
            tabIndex={-1}
            className="-order-1 min-w-0 scroll-mt-20 outline-none lg:order-none lg:col-span-3"
          >
            <AssetDetailDrawer
              key={selected}
              assetId={selected}
              onChanged={(): void => {
                void loadItems();
              }}
              onClose={closeDetail}
            />
          </div>
        ) : null}
      </div>
      {confirmDialog}
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default LibraryPage;
