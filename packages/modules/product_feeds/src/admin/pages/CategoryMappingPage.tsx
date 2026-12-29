import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { TaxonomyProviderCode } from '@endora-commerce/contracts';
import { Alert, AlertDescription, Button, Card, CardContent, Input, Label, PageHeader, Select } from '@endora-commerce/admin-kit/ui';
import type { ComboboxOption } from '@endora-commerce/admin-kit/ui';
import { normalize, useAuth, useScopeRead } from '@endora-commerce/admin-kit/lib';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  feedTaxonomiesClient,
  type CategoryMappingRowDto,
  type InstalledTaxonomy,
  type TaxonomyCoverage,
  type TaxonomyNodeOption,
} from '../taxonomy-api.js';
import { CategoryMappingRow } from '../components/CategoryMappingRow.js';

/**
 * Category → provider taxonomy mapping — ux-design §2.8, FR-079–FR-081, FR-085.
 *
 * **Two presentations, one row grammar.** Up to the tree ceiling the categories
 * are indented so containment shows inheritance at a glance; above it the same
 * rows are rendered flat and paged, with `inherited from X` carrying explicitly
 * what the indentation used to imply. Nothing is re-learned and no capability
 * is lost — and no virtualisation library is introduced for a screen that is
 * set up once and reviewed rarely.
 *
 * The screen has **no sidebar entry by design** (ux-design §1.1); the command
 * palette is its discovery path, which is exactly the case Principle XVI exists
 * for.
 *
 * The coverage strip is a `role="progressbar"` **and** the same numbers as
 * text: a proportion an operator cannot read off a bar is not information.
 *
 * **The installed-taxonomy read carries a `.catch`, and the empty branch tells
 * the two apart.** Both halves are needed: without the `.catch` a failed request
 * is an unhandled rejection, and with only the `.catch` the message would be set
 * on a screen that returns early on `installed.length === 0` and never renders
 * it — so the failure would still read as "no provider taxonomy is installed",
 * which is a different and worse answer than "this did not load".
 */

/** Above this many categories the tree becomes a paged flat list (data-model §10). */
const TREE_CEILING = 1_000;

/** One page of the flat-list fallback. */
const FLAT_PAGE_SIZE = 100;

/** Node search debounce; the operator is typing, not the machine. */
const SEARCH_DEBOUNCE_MS = 300;

export function CategoryMappingPage(): ReactNode {
  const t = useTranslation('product_feeds');
  const tc = useTranslation('core');
  const { language } = useAppLanguage();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('product_feeds:write');

  const [installed, setInstalled] = useState<InstalledTaxonomy[]>([]);
  const [providerCode, setProviderCode] = useState<TaxonomyProviderCode>('google_merchant');
  const [rows, setRows] = useState<CategoryMappingRowDto[] | null>(null);
  const [coverage, setCoverage] = useState<TaxonomyCoverage | null>(null);
  const [nodes, setNodes] = useState<TaxonomyNodeOption[]>([]);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const searchTimer = useRef<number | null>(null);

  useEffect(() => {
    void feedTaxonomiesClient
      .listInstalled()
      .then((r) => {
        setInstalled(r.data);
        const first = r.data[0];
        if (first) setProviderCode(first.providerCode);
      })
      .catch(() => {
        setError(t('mapping.loadFailed'));
      });
  }, [t]);

  // Issue #3839 — the rows and the nodes belong to one provider: none is shown, and none is
  // mapped, under another one.
  const read = useScopeRead(
    installed.length === 0 ? null : `${providerCode} ${language}`,
    () =>
      Promise.all([
        feedTaxonomiesClient.listMappings({ providerCode, lang: language, limit: 1000 }),
        feedTaxonomiesClient.coverage(providerCode),
        feedTaxonomiesClient.searchNodes({ providerCode, lang: language, limit: 50 }),
      ]),
    ([mappings, cov, initialNodes]) => {
      setRows(mappings.data);
      setCoverage(cov.data);
      setNodes(initialNodes.data);
      setError(null);
    },
  );
  const shownRows = read.state === 'ready' ? rows : null;
  const shownCoverage = read.state === 'ready' ? coverage : null;
  const chosenProvider = useRef(providerCode);
  chosenProvider.current = providerCode;

  // Only the last search may fill the picker, and none of the provider chosen before.
  const searchRequest = useRef(0);
  useEffect(
    () => () => {
      searchRequest.current += 1;
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    },
    [providerCode, language],
  );

  const searchNodes = useCallback(
    (query: string): void => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
      const request = ++searchRequest.current;
      searchTimer.current = window.setTimeout(() => {
        void feedTaxonomiesClient
          .searchNodes({
            providerCode,
            lang: language,
            ...(query ? { q: query } : {}),
            limit: 50,
          })
          .then((r) => {
            if (request === searchRequest.current) setNodes(r.data);
          });
      }, SEARCH_DEBOUNCE_MS);
    },
    [providerCode, language],
  );

  const setMapping = async (
    categoryId: string,
    nodeExternalId: string | null,
  ): Promise<void> => {
    try {
      const saved = await feedTaxonomiesClient.setMapping({
        providerCode,
        categoryId,
        nodeExternalId,
      });
      // Another provider is chosen by now: its rows are not this answer's.
      if (chosenProvider.current !== providerCode) return;
      // The server answers with the EFFECTIVE row, so clearing an override
      // immediately shows the inherited value rather than an empty cell.
      setRows((current) =>
        (current ?? []).map((row) =>
          row.categoryId === categoryId ? { ...row, ...saved.data } : row,
        ),
      );
      // Descendants may have changed too; refresh the coverage numbers and the
      // rows rather than guessing at the propagation client-side.
      read.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const nodeOptions: ComboboxOption<string>[] = useMemo(
    () => nodes.map((node) => ({ value: node.externalId, label: node.fullPath })),
    [nodes],
  );

  const filtered = useMemo(() => {
    const all = shownRows ?? [];
    const needle = normalize(filter);
    if (needle === '') return all;
    return all.filter((row) => normalize(row.categoryName).includes(needle));
  }, [shownRows, filter]);

  const useFlatList = (shownRows?.length ?? 0) > TREE_CEILING;
  const visible = useFlatList
    ? filtered.slice(page * FLAT_PAGE_SIZE, (page + 1) * FLAT_PAGE_SIZE)
    : filtered;

  if (installed.length === 0) {
    // A failed `listInstalled` leaves this list empty too, and "no provider
    // taxonomy is installed" is then a claim about the platform that the screen
    // has no evidence for. So the error wins the branch: an operator can tell a
    // failure from an absence, and retrying is a page reload rather than a
    // support ticket about a taxonomy that is in fact installed.
    return (
      <div>
        <PageHeader title={t('mapping.title')} description={t('mapping.subtitle')} />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <Alert>
            <AlertDescription>{t('mapping.noTaxonomy')}</AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  const covered = shownCoverage
    ? shownCoverage.explicitlyMapped + shownCoverage.coveredByInheritance
    : 0;
  const percent =
    shownCoverage && shownCoverage.totalCategories > 0
      ? Math.round((covered / shownCoverage.totalCategories) * 100)
      : 0;

  return (
    <div>
      <PageHeader
        title={t('mapping.title')}
        description={t('mapping.subtitle')}
        back={{ label: t('page.title'), to: '/product-feeds' }}
        actions={
          // The taxonomy-updates screen has no sidebar entry, so this is its
          // in-context way in: an operator wondering why a node is missing is
          // already looking at the mapping they are trying to fix.
          <Button asChild variant="outline" size="sm">
            <Link to="/product-feeds/taxonomy-revisions">{t('mapping.updates.cta')}</Link>
          </Button>
        }
      />

      {read.error !== null && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="space-y-2">
            <p>{t('mapping.loadFailed')}</p>
            <Button type="button" variant="outline" size="sm" onClick={read.retry}>
              {tc('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card className="mb-4">
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mapping-provider">{t('mapping.provider')}</Label>
              <Select
                id="mapping-provider"
                value={providerCode}
                onChange={(e) => {
                  setProviderCode(e.target.value as TaxonomyProviderCode);
                  setPage(0);
                }}
              >
                {installed.map((taxonomy) => (
                  <option key={taxonomy.providerCode} value={taxonomy.providerCode}>
                    {taxonomy.providerCode} — {taxonomy.revision}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-1 flex-col gap-1.5">
              <Label htmlFor="mapping-filter">{t('mapping.filter')}</Label>
              <Input
                id="mapping-filter"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                }}
              />
            </div>
          </div>

          {shownCoverage && (
            <div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={shownCoverage.totalCategories}
                aria-valuenow={covered}
                aria-label={t('mapping.coverage.label')}
                className="h-2 w-full overflow-hidden rounded bg-muted"
              >
                <div className="h-full bg-emerald-500" style={{ width: `${percent}%` }} />
              </div>
              {/* The same information as text — a bar alone is not readable. */}
              <p className="mt-1.5 text-sm text-muted-foreground">
                {t('mapping.coverage.explicit')}: {shownCoverage.explicitlyMapped} ·{' '}
                {t('mapping.coverage.inherited')}: {shownCoverage.coveredByInheritance} ·{' '}
                {t('mapping.coverage.uncovered')}: {shownCoverage.uncovered} ·{' '}
                {t('mapping.coverage.total')}: {shownCoverage.totalCategories}
                {shownCoverage.staleMappings > 0 && (
                  <>
                    {' · '}
                    <span className="text-amber-600">
                      {t('mapping.coverage.stale')}: {shownCoverage.staleMappings}
                    </span>
                  </>
                )}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {read.state === 'failed' ? null : shownRows === null ? (
        <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground" aria-busy="true">
          {t('mapping.title')}…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {filter.trim() === ''
              ? t('mapping.empty.categories')
              : t('mapping.empty.filtered')}
          </p>
        </div>
      ) : (
        <>
          {useFlatList && (
            <p className="mb-2 text-xs text-muted-foreground">{t('mapping.flatListNotice')}</p>
          )}
          <ul className="rounded-lg border px-3">
            {visible.map((row) => (
              <CategoryMappingRow
                key={row.categoryId}
                row={row}
                // Flat list: no indentation, `inherited from X` carries it.
                indent={useFlatList || filter.trim() !== '' ? 0 : row.categoryDepth}
                canWrite={canWrite}
                options={nodeOptions}
                onSearch={searchNodes}
                onChange={(next) => setMapping(row.categoryId, next)}
                onUndo={(previous) => setMapping(row.categoryId, previous)}
              />
            ))}
          </ul>

          {useFlatList && (
            <div className="mt-3 flex items-center justify-between">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                {t('mapping.page.previous')}
              </Button>
              <span className="text-sm text-muted-foreground">
                {page * FLAT_PAGE_SIZE + 1}–
                {Math.min((page + 1) * FLAT_PAGE_SIZE, filtered.length)} / {filtered.length}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={(page + 1) * FLAT_PAGE_SIZE >= filtered.length}
                onClick={() => setPage((p) => p + 1)}
              >
                {t('mapping.page.next')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default CategoryMappingPage;
