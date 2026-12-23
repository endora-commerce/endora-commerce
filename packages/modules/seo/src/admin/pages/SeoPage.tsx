import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { SeoEntityType, SitemapChannelStatus } from '@endora-commerce/contracts';
import { ApiError, apiBaseUrl, apiClient, formatDateTime, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, InlineStatus, PageHeader, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { CategorySelect, CmsPagePicker, ProductPicker } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { SeoMetaScopeEditor } from './SeoMetaScopeEditor.js';
import { RecentImports } from '../components/RecentImports.js';
import { seoEntityTypeLabels } from '../lib/labels.js';
import { isUuidShape } from '@endora-commerce/contracts';

interface SitemapListEnvelope {
  data: SitemapChannelStatus[];
}
interface RegenerateEnvelope {
  data: {
    salesChannelCode: string;
    generatedAt: string;
    urlCount: number;
    byteSize: number;
  };
}

/**
 * Every entity type the meta card can address, each picked by its own picker
 * (issue #2703): a product from the product picker, a category from the
 * category select, a CMS page from the CMS page picker. The list is the
 * label map's, which is typed over the published union, and `EntityPicker`
 * switches over the same union: a new type is a type error until it has both.
 *
 * `cms_page` is offered only while `cms` is present and the administrator can
 * list its pages (`cms.read`, the gate of the picker's list endpoint): without
 * `cms` the screen does not offer CMS pages (`specs/217-sitemap-index/`
 * FR-075, NF-3), and without `cms.read` the picker would answer 403 over an
 * empty list.
 */
const ENTITY_TYPES: readonly SeoEntityType[] = seoEntityTypeLabels.values;

function useOfferedEntityTypes(): readonly SeoEntityType[] {
  const { isPresent } = useModulePresence();
  const { hasPermission } = useAuth();
  const cmsPages = isPresent('cms') && hasPermission('cms.read');
  return useMemo(() => ENTITY_TYPES.filter((type) => type !== 'cms_page' || cmsPages), [cmsPages]);
}

export function SeoPage(): ReactNode {
  const t = useTranslation('core');
  return (
    <>
      <PageHeader title={t('seo.page.title')} />
      <div className="space-y-4">
        <SitemapCard />
        <MetaEditorCard />
        {/* Spec 216 (US5): the SEO metadata sheet's imports and their undo, at `#recent-imports`. */}
        <RecentImports />
      </div>
    </>
  );
}

function SitemapCard(): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('core');
  const [rows, setRows] = useState<SitemapChannelStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyChannel, setBusyChannel] = useState<string | null>(null);
  // A regeneration's result is said in the card header, in a region mounted
  // before it has text — not a success banner (issue #1499, DEC-12 a).
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await apiClient.get<SitemapListEnvelope>('/api/v1/admin/seo/sitemap');
      setRows(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('seo.sitemap.error.load'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const regenerate = useCallback(
    async (code: string): Promise<void> => {
      setBusyChannel(code);
      clearStatus();
      setError(null);
      try {
        const res = await apiClient.post<RegenerateEnvelope>(
          `/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/regenerate`,
        );
        showStatus(
          t('seo.sitemap.regenerated', {
            code,
            count: res.data.urlCount,
            size: formatBytes(res.data.byteSize),
          }),
        );
        await refresh();
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('seo.sitemap.error.regenerate'));
      } finally {
        setBusyChannel(null);
      }
    },
    [refresh, t, clearStatus, showStatus],
  );

  const fetchXml = useCallback(async (code: string): Promise<Blob> => {
    // The kit's published origin (`admin-kit-publishes-api-base-url`), not a second
    // read of `import.meta.env`: the sitemap XML is downloaded rather than fetched
    // through `apiClient`, so this screen needs the origin the client was built from.
    const url = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/xml`;
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.blob();
  }, []);

  const preview = useCallback(
    async (code: string): Promise<void> => {
      setBusyChannel(code);
      setError(null);
      clearStatus();
      try {
        const blob = await fetchXml(code);
        const objectUrl = URL.createObjectURL(blob);
        const newWindow = window.open(objectUrl, '_blank', 'noopener,noreferrer');
        // Revoke after the new window has had a chance to load.
        setTimeout((): void => URL.revokeObjectURL(objectUrl), 60_000);
        if (!newWindow) {
          setError(t('seo.sitemap.error.popupBlocked'));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t('seo.sitemap.error.preview'));
      } finally {
        setBusyChannel(null);
      }
    },
    [fetchXml, t, clearStatus],
  );

  const download = useCallback(
    async (code: string): Promise<void> => {
      setBusyChannel(code);
      setError(null);
      clearStatus();
      try {
        const blob = await fetchXml(code);
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = `sitemap-${code}.xml`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(objectUrl);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('seo.sitemap.error.download'));
      } finally {
        setBusyChannel(null);
      }
    },
    [fetchXml, t, clearStatus],
  );

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle>{t('seo.sitemap.title')}</CardTitle>
        <InlineStatus {...statusProps} />
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {loading ? (
          <p className="text-sm text-muted-foreground">{t('seo.sitemap.loading')}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('seo.sitemap.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.sitemap.column.channel')}</TableHead>
                <TableHead>{t('seo.sitemap.column.storefrontUrl')}</TableHead>
                <TableHead>{t('seo.sitemap.column.lastGenerated')}</TableHead>
                <TableHead className="text-right">{t('seo.sitemap.column.urls')}</TableHead>
                <TableHead className="text-right">{t('seo.sitemap.column.size')}</TableHead>
                <TableHead className="text-right">{t('seo.sitemap.column.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const busy = busyChannel === row.salesChannelCode;
                return (
                  <TableRow key={row.salesChannelCode}>
                    <TableCell>
                      <div className="font-medium">{row.salesChannelName}</div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {row.salesChannelCode}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-mono text-xs">{row.storefrontUrl}</div>
                      <div className="text-xs text-muted-foreground">
                        {t('seo.sitemap.sourcePrefix')} {row.storefrontUrlSource}
                      </div>
                    </TableCell>
                    <TableCell>
                      {row.generatedAt ? formatDateTime(row.generatedAt, language) : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.urlCount?.toLocaleString() ?? '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.byteSize ? formatBytes(row.byteSize) : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={(): void => {
                            void regenerate(row.salesChannelCode);
                          }}
                        >
                          {busy ? '…' : t('seo.sitemap.regenerate')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || row.generatedAt === null}
                          onClick={(): void => {
                            void preview(row.salesChannelCode);
                          }}
                        >
                          {t('seo.sitemap.preview')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || row.generatedAt === null}
                          onClick={(): void => {
                            void download(row.salesChannelCode);
                          }}
                        >
                          {t('seo.sitemap.download')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <p className="text-xs text-muted-foreground">
          {t('seo.sitemap.help.prefix')} <code>sales_channels.storefront_url</code>{' '}
          {t('seo.sitemap.help.middle')} <code>STOREFRONT_BASE_URL</code> {t('seo.sitemap.help.suffix')}
        </p>
      </CardContent>
    </Card>
  );
}

function isOfferedType(offered: readonly SeoEntityType[], value: string | null): value is SeoEntityType {
  return value !== null && (offered as readonly string[]).includes(value);
}

/** A product, a category and a CMS page are addressed by a UUID; nothing else names one. */
function isEntityId(value: string | null): value is string {
  return value !== null && isUuidShape(value);
}

/**
 * A language tag as the meta-tag editor's free-text language field takes it: the override
 * contract's 2–10 characters, shaped like `pl-PL`. The editor offers no list of languages — any
 * tag can be typed — so this is the whole test; anything else keeps the editor's default.
 */
function isLanguageTag(value: string | null): value is string {
  return value !== null && value.length >= 2 && value.length <= 10 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(value);
}

function MetaEditorCard(): ReactNode {
  const t = useTranslation('core');
  const tSeo = useTranslation('seo');
  const offered = useOfferedEntityTypes();
  const [chosenType, setEntityType] = useState<SeoEntityType>('product');
  const [chosenId, setEntityId] = useState('');
  // A type that stops being offered (`cms` switched off while the screen is open) falls back
  // to a product with nothing selected rather than editing what is no longer reachable.
  const chosenOffered = offered.includes(chosenType);
  const entityType: SeoEntityType = chosenOffered ? chosenType : 'product';
  const entityId = chosenOffered ? chosenId : '';
  // Feature 163 (owner decision UX-4 = A) — `?entityType=product&entityId=<id>` opens the
  // screen on that entity; the product editor's SEO link points here. Applied on mount and on
  // every navigation to such an address, the same one again included (each has its own location
  // key); an unknown or unoffered type is ignored, and is read again once the module presence
  // resolves (it is fail-closed until then). The address is anybody's to write, so an id that is
  // not a UUID is ignored too and sends nothing — it would otherwise become a path segment of the
  // editor's admin requests (S-M1). Spec 216 — `&language=<tag>` (a Recent imports conflict)
  // opens the meta-tag editor on that language; a missing or malformed one leaves the editor's own
  // default.
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const linkedType = searchParams.get('entityType');
  const linkedId = searchParams.get('entityId');
  const linkedLanguage = searchParams.get('language');
  /** The last deep link applied: its language, and a number bumped by every application. */
  const [link, setLink] = useState<{ readonly language: string | null; readonly seq: number }>({ language: null, seq: 0 });
  const appliedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (appliedKeyRef.current === location.key) return;
    if (!isOfferedType(offered, linkedType) || !isEntityId(linkedId)) return;
    appliedKeyRef.current = location.key;
    setEntityType(linkedType);
    setEntityId(linkedId);
    setLink((previous) => ({ language: isLanguageTag(linkedLanguage) ? linkedLanguage : null, seq: previous.seq + 1 }));
  }, [offered, location.key, linkedType, linkedId, linkedLanguage]);

  // Spec 216 (design audit T099, B4) — a deep link applied here (a Recent imports conflict, which
  // only changes this page's address) brings the editor into view and puts focus on its heading:
  // on a phone the card is screens away, and the link would otherwise seem to do nothing. Once per
  // application, after the link took effect.
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (link.seq === 0) return;
    const card = cardRef.current;
    // `scrollIntoView` is absent from some non-browser DOMs (jsdom).
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'start' });
    headingRef.current?.focus({ preventScroll: true });
  }, [link.seq]);

  /** An entity the operator picks is opened on the editor's default language, as before any link. */
  const forgetLinkedLanguage = (): void => setLink((previous) => ({ ...previous, language: null }));

  return (
    <Card ref={cardRef} className="scroll-mt-4">
      <CardHeader>
        <CardTitle ref={headingRef} tabIndex={-1} className="focus:outline-none">
          {t('seo.meta.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <Select
            className="w-auto"
            aria-label={tSeo('entityType.label')}
            value={entityType}
            onChange={(e): void => {
              setEntityType(e.target.value as SeoEntityType);
              setEntityId('');
              forgetLinkedLanguage();
            }}
          >
            {offered.map((et) => (
              <option key={et} value={et}>
                {seoEntityTypeLabels.label(tSeo, et)}
              </option>
            ))}
          </Select>
          <div className="w-80">
            <EntityPicker
              type={entityType}
              value={entityId}
              onChange={(id): void => {
                setEntityId(id);
                forgetLinkedLanguage();
              }}
            />
          </div>
        </div>

        {entityId.trim() && entityType === 'product' ? (
          // Feature 174 (FR-094): a product's SEO is edited in the product editor, at its scope.
          <div className="space-y-2" data-testid="seo-product-link">
            <p className="m-0 text-sm text-muted-foreground">{tSeo('productLink.hint')}</p>
            <Button asChild variant="outline" size="sm">
              <Link to={`/catalog/products/${encodeURIComponent(entityId)}?tab=seo`}>
                {tSeo('productLink.editInEditor')}
              </Link>
            </Button>
          </div>
        ) : entityId.trim() && entityType !== 'product' ? (
          <SeoMetaScopeEditor
            key={`${entityType}:${entityId}`}
            entityType={entityType}
            entityId={entityId}
            linkedLanguage={link.language ?? undefined}
            linkSeq={link.seq}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The id picker of one entity type — exhaustive over the union, so every type has its own. */
function EntityPicker(props: {
  readonly type: SeoEntityType;
  readonly value: string;
  readonly onChange: (id: string) => void;
}): ReactNode {
  const value = props.value || null;
  const onChange = (v: string | null): void => props.onChange(v ?? '');
  switch (props.type) {
    case 'product':
      return <ProductPicker mode="select" value={value} onChange={onChange} includeArchived />;
    case 'category':
      return <CategorySelect value={value} onChange={onChange} />;
    case 'cms_page':
      return <CmsPagePicker value={value} onChange={onChange} />;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
export default SeoPage;
