import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import type {
  AdminProductContent,
  AdminProductContentLanguageStatus,
  AdminProductContentList,
  AdminZoneProps,
  CustomFieldAdminAccess,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, preferredContentLanguage, useAdminName, useAuth, useUnsavedChangesPrompt } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Card, CardContent, CardHeader, CardTitle, InlineStatus, PageHeader, TabPanel, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { ContentLanguageTabs, offerContentLanguages, type ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';
import { ProductContentCard } from '../components/ProductContentCard.js';
import { editorAdminAccess } from '../lib/attribute-admin-access.js';
import { ContentLanguageNotes, OutsideLanguageNotice, contentLanguageFallback, offeredLanguages, readChannelLanguages } from '../components/ContentLanguageNotes.js';

type EditorZoneProps = AdminZoneProps<'product.content.editor'>;

/** The language strip's ids: its tabs name the editor below them (`aria-controls`). */
const CONTENT_TABS_ID = 'product-content-language';

/**
 * The product content screen (`/catalog/products/:id/content/:attributeKey`,
 * feature 172, `specs/172-product-content-attributes/` contracts/admin-surfaces.md
 * §3) — the twin of the category content screen, for one Page Builder content
 * attribute of one product.
 *
 * **This screen owns the document and no editor.** It loads the per-language
 * envelope, keeps the draft, and saves every edited language with one `PUT`.
 * The canvas is whatever contributes to `product.content.editor` — the module
 * that owns a Page Builder — so this module names none and compiles against
 * none: it cannot be switched off and the Page Builder's owner can, so a
 * platform where nobody contributes (or an operator without that module's read
 * code) is a state this screen renders with its own sentence (FR-050).
 *
 * A screen of its own rather than an inline canvas on the product form: a
 * canvas needs a page's width, the screen can be linked to directly, and the
 * product form's unsaved-changes handling stays separate from the content's.
 */
export function ProductContentPage(): ReactNode {
  const t = useTranslation('catalog');
  const { language: adminLanguage } = useTranslationContext();
  // #2597 — the product's and the attribute's names in the admin language, any enabled one.
  const adminName = useAdminName();
  const { id, attributeKey: keyParam } = useParams();
  const productId = id ?? '';
  const attributeKey = keyParam ?? '';
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('catalog:write');

  const [productName, setProductName] = useState<Record<string, string> | undefined>(undefined);
  const [attributeLabel, setAttributeLabel] = useState<Record<string, string> | undefined>(undefined);
  // Issue #1336 (feature 175 FR-036) — the attribute's admin access level and its stored
  // languages' summaries: a read-only attribute shows the summary and no canvas, a hidden one
  // neither, so a bookmark to either screen offers nothing to edit. Not access control (FR-007).
  const [access, setAccess] = useState<CustomFieldAdminAccess>('edit');
  const [storedSummary, setStoredSummary] = useState<readonly AdminProductContentLanguageStatus[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notAvailable, setNotAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Issue #1499 (UX audit SALES-17, DEC-12 a) — "Saved" is said beside Save,
  // in a region mounted before it has text, not as a success banner above the
  // canvas; the next edit clears it.
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  // #1507 — the sales channels' languages, then any stored one no channel offers (ruling Q3).
  const [offer, setOffer] = useState<ContentLanguageOffer>({ editable: [], outside: [], degraded: 'loading' });
  const languages = useMemo(() => offeredLanguages(offer), [offer]);
  const [activeLanguage, setActiveLanguage] = useState<string>('');
  // What the editor is seeded with for the active language. It changes when
  // the language does and when a load lands — never on an edit or a save, so
  // a keystroke in the canvas does not hand the canvas a new document.
  const [seed, setSeed] = useState<{ language: string; data: unknown; revision: number }>({
    language: '',
    data: null,
    revision: 0,
  });
  // The draft envelope. A ref, for the same reason: an edit is reported on
  // every change in the canvas and must not re-render the canvas' host.
  const draft = useRef<Record<string, unknown>>({});

  useUnsavedChangesPrompt(dirty);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setNotAvailable(false);
    setError(null);
    void (async (): Promise<void> => {
      try {
        const [content, list, product, channels] = await Promise.all([
          apiClient.get<{ data: AdminProductContent }>(
            `/api/v1/admin/catalog/products/${productId}/content/${attributeKey}`,
          ),
          apiClient.get<{ data: AdminProductContentList }>(`/api/v1/admin/catalog/products/${productId}/content`),
          apiClient.get<{ data: { name: Record<string, string> } }>(`/api/v1/admin/catalog/products/${productId}`),
          readChannelLanguages(),
        ]);
        if (cancelled) return;
        const stored = content.data.content?.languages ?? {};
        const nextOffer = offerContentLanguages(channels, Object.keys(stored), contentLanguageFallback(Object.keys(stored), adminLanguage));
        draft.current = { ...stored };
        // #2597 — the editable tab of the admin's language when one is offered, else the first.
        const first = preferredContentLanguage(nextOffer.editable, adminLanguage) ?? offeredLanguages(nextOffer)[0] ?? '';
        setProductName(product.data.name);
        const entry = list.data.attributes.find((attribute) => attribute.key === attributeKey);
        setAttributeLabel(entry?.label);
        setAccess(editorAdminAccess({ adminAccess: entry?.adminAccess }));
        setStoredSummary(entry?.languages ?? []);
        setOffer(nextOffer);
        setActiveLanguage(first);
        setSeed((previous) => ({ language: first, data: stored[first] ?? null, revision: previous.revision + 1 }));
        setDirty(false);
        setLoaded(true);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setNotAvailable(true);
          return;
        }
        setError(err instanceof ApiError ? err.envelope.error.message : t('productContent.error.load'));
      }
    })();
    return (): void => {
      cancelled = true;
    };
    // `t` is stable per language; reloading on a language switch would drop an
    // unsaved draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, attributeKey]);

  const selectLanguage = useCallback((next: string): void => {
    setActiveLanguage(next);
    setSeed((previous) => ({ language: next, data: draft.current[next] ?? null, revision: previous.revision + 1 }));
  }, []);

  const save = useCallback(async (): Promise<void> => {
    setSaving(true);
    setError(null);
    clearStatus();
    try {
      const res = await apiClient.put<{ data: AdminProductContent }>(
        `/api/v1/admin/catalog/products/${productId}/content/${attributeKey}`,
        { content: { languages: { ...draft.current } } },
      );
      draft.current = { ...(res.data.content?.languages ?? {}) };
      setDirty(false);
      showStatus(t('productContent.success.save'));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('productContent.error.save'));
    } finally {
      setSaving(false);
    }
  }, [productId, attributeKey, t, showStatus, clearStatus]);

  // One object per seed, so the zone's own memo holds between edits.
  const zoneProps = useMemo(
    (): EditorZoneProps => ({
      productId,
      attributeKey,
      language: seed.language,
      data: seed.data,
      onChange: (data: unknown): void => {
        draft.current = { ...draft.current, [seed.language]: data };
        setDirty(true);
        clearStatus();
      },
    }),
    [productId, attributeKey, seed, clearStatus],
  );
  // Z15 — counted, not named: the filter has already applied both presence
  // axes and the contributor's own permission.
  const editors = useAdminZone('product.content.editor', zoneProps);

  const attribute = adminName(attributeLabel, attributeKey);
  const product = adminName(productName, '');
  const back = { label: product || t('productContent.action.back'), to: `/catalog/products/${productId}?tab=attributes` };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('productContent.page.title', { attribute, product })}
        description={t('productContent.page.description')}
        back={back}
      />

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {notAvailable ? (
        <Alert>
          <AlertDescription>{t('productContent.error.notAvailable')}</AlertDescription>
        </Alert>
      ) : !loaded ? (
        error ? null : <p className="text-sm text-muted-foreground">{t('productContent.loading')}</p>
      ) : access === 'hidden' ? (
        <Alert>
          <AlertDescription>{t('productContent.hidden')}</AlertDescription>
        </Alert>
      ) : access === 'read' ? (
        <ProductContentCard
          productId={productId}
          attributeKey={attributeKey}
          label={attribute}
          languages={languages}
          stored={storedSummary}
          preferredLanguage={activeLanguage}
          blocker="readOnly"
        />
      ) : editors.length === 0 ? (
        <Alert>
          <AlertDescription>
            <strong className="block">{t('productContent.noEditor.title')}</strong>
            {t('productContent.noEditor.description')}
          </AlertDescription>
        </Alert>
      ) : (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="space-y-2">
              <CardTitle>
                {t('productContent.editor.title', { language: activeLanguage })}
              </CardTitle>
              <ContentLanguageTabs languages={languages} activeLanguage={activeLanguage} onChange={selectLanguage} idBase={CONTENT_TABS_ID} />
              <ContentLanguageNotes offer={offer} />
            </div>
            {canWrite ? (
              <div className="flex flex-wrap items-center gap-3">
                <InlineStatus {...statusProps} />
                <Button type="button" disabled={!dirty || saving} onClick={(): void => void save()}>
                  {saving ? t('productContent.action.saving') : t('productContent.action.save')}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('productContent.readOnly')}</p>
            )}
          </CardHeader>
          <CardContent>
            {/* Keyed on the seed: a language switch or a load mounts a fresh
                editor on that document, and an edit or a save never does. */}
            <TabPanel idBase={CONTENT_TABS_ID} value={activeLanguage} tabIndex={-1}>
              {offer.outside.includes(activeLanguage) ? (
                <OutsideLanguageNotice language={activeLanguage} />
              ) : (
                <div key={`${seed.language}:${seed.revision}`}>
                  <AdminZone name="product.content.editor" props={zoneProps} />
                </div>
              )}
            </TabPanel>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/**
 * The default export a route declaration's dynamic-import factory resolves
 * (feature 091, R6). The named export stays: it is the spelling this module's
 * own tests use.
 */
export default ProductContentPage;
