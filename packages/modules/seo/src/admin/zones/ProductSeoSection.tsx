import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { SEO_PRODUCT_META_MAX, ogImageUrlSchema, type AdminZoneProps, type ResolvedMeta, type ScopeRef, type ScopedFieldView } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { Button, EditorSection, Input, Textarea } from '@endora-commerce/admin-kit/ui';
import { ScopedField, ScopedFieldGrid } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ProductIndexingGroup, type ProductDirectivesRead } from './ProductIndexingGroup.js';

/**
 * Feature 174 (T125; US10, FR-090…FR-093, `contracts/editor-ui.md` §5) — `seo`'s section of
 * the product editor, contributed to `product.editor.seo`. It shows the product's SEO fields at
 * the **editor scope** (Global, Channel or Channel × language) as `ScopedField`s with their
 * source, read from `GET /api/v1/admin/seo/meta/product/:id`; an empty field names the derived
 * value the storefront falls back to. It never writes: every change goes to the host through
 * `onStage`, and the product editor's one Save writes it with the catalog values in one Command.
 *
 * When the host's read already carries the SEO views (`view`), those are shown, so the section
 * and the editor agree after a save; the section's own read then supplies the derived values.
 *
 * Spec 220 (T036) — a third group, *Indexing*, holds the page directives (`ProductIndexingGroup`),
 * staged through the same `onStage` under `robots` / `canonical`.
 */

export type ProductSeoSectionProps = AdminZoneProps<'product.editor.seo'>;

type SeoField = 'title' | 'description' | 'ogTitle' | 'ogDescription' | 'ogImageUrl';
/** The sections of the tab: what a search engine shows, and what a shared link shows. */
const GROUPS: readonly { key: 'search' | 'social'; fields: readonly SeoField[] }[] = [
  { key: 'search', fields: ['title', 'description'] },
  { key: 'social', fields: ['ogTitle', 'ogDescription', 'ogImageUrl'] },
];
const MULTILINE = new Set<SeoField>(['description', 'ogDescription']);

interface SeoProductRead {
  scope: ScopeRef;
  scoped: Record<SeoField, ScopedFieldView<string>>;
  resolved: ResolvedMeta;
  /** Spec 220 — absent from a backend that predates the page directives: no *Indexing* group then. */
  directives?: ProductDirectivesRead;
}

function query(scope: ScopeRef): string {
  if (scope.level === 'global') return '';
  const sp = new URLSearchParams({ channelId: scope.channelId });
  if (scope.level === 'channel_language') sp.set('languageCode', scope.languageCode);
  return `?${sp.toString()}`;
}

function derivedOf(field: SeoField, resolved: ResolvedMeta): string | null {
  switch (field) {
    case 'title':
      return resolved.title || null;
    case 'description':
      return resolved.description || null;
    case 'ogTitle':
      return resolved.openGraph.title || null;
    case 'ogDescription':
      return resolved.openGraph.description || null;
    case 'ogImageUrl':
      return resolved.openGraph.image;
  }
}

export function ProductSeoSection(props: ProductSeoSectionProps): ReactNode {
  const { productId, scope, scopeLabel, parentScopeLabel, view, staged, onStage, readOnly, errors, version } = props;
  const t = useTranslation('seo');
  const [read, setRead] = useState<SeoProductRead | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  /** The image address is being typed: it is checked once the operator leaves the field or saves. */
  const [typingImage, setTypingImage] = useState(false);
  const scopeQuery = query(scope);

  const load = useCallback(async (): Promise<SeoProductRead> => {
    const res = await apiClient.get<{ data: SeoProductRead }>(
      `/api/v1/admin/seo/meta/product/${encodeURIComponent(productId)}${scopeQuery}`,
    );
    return res.data;
  }, [productId, scopeQuery]);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    load()
      .then((data) => {
        if (!cancelled) setRead(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return (): void => {
      cancelled = true;
    };
    // A Save (or a copy) moves the product's version: read again so the derived values follow.
  }, [load, reload, view, version]);

  if (failed && !read) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="product-seo-error">
        <span role="alert" className="text-destructive">
          {t('productSeo.loadFailed')}
        </span>
        <Button type="button" variant="outline" size="sm" className="max-lg:min-h-11" onClick={(): void => setReload((n) => n + 1)}>
          <RotateCw size={14} aria-hidden="true" /> {t('productSeo.retry')}
        </Button>
      </div>
    );
  }
  if (!read) {
    return (
      <div aria-busy="true" className="space-y-2" data-testid="product-seo-loading">
        <span className="sr-only">{t('productSeo.loading')}</span>
        {[0, 1].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
        ))}
      </div>
    );
  }

  const views = (view ?? read.scoped) as Record<SeoField, ScopedFieldView<string>>;
  const renderField = (field: SeoField): ReactNode => {
    const fieldView = views[field];
    if (!fieldView) return null;
    const derived = derivedOf(field, read.resolved);
    const op = staged.get(field);
    const shown = op?.op === 'set' ? op.value : op?.op === 'empty' || op?.op === 'inherit' ? null : fieldView.value;
    const note = !shown && derived ? t('productSeo.derived', { value: derived }) : undefined;
    return (
      <ScopedField<string>
        key={field}
        id={`product-seo-${field}`}
        label={t(`productSeo.field.${field}`)}
        fieldPath={`seo:${field}`}
        view={fieldView}
        scope={scope}
        scopeLabel={scopeLabel}
        parentScopeLabel={parentScopeLabel ?? ''}
        staged={op}
        onStage={(next): void => onStage(field, next)}
        readOnly={readOnly}
        textField
        wide={MULTILINE.has(field)}
        note={note}
        error={errors[field] ?? (field === 'ogImageUrl' && !typingImage && op?.op === 'set' && !ogImageUrlSchema.safeParse(op.value).success ? t('metaScope.problem.ogImageUrl') : undefined)}
        renderControl={({ value, readOnly: ro, onChange, inputProps }): ReactNode =>
          MULTILINE.has(field) ? (
            <Textarea
              {...inputProps}
              rows={3}
              readOnly={ro}
              maxLength={SEO_PRODUCT_META_MAX[field]}
              placeholder={derived ?? undefined}
              value={value ?? ''}
              onChange={(e): void => onChange(e.target.value === '' ? null : e.target.value)}
            />
          ) : (
            <Input
              {...inputProps}
              type={field === 'ogImageUrl' ? 'url' : 'text'}
              readOnly={ro}
              maxLength={SEO_PRODUCT_META_MAX[field]}
              placeholder={derived ?? undefined}
              value={value ?? ''}
              onChange={(e): void => {
                if (field === 'ogImageUrl') setTypingImage(true);
                onChange(e.target.value === '' ? null : e.target.value);
              }}
              onBlur={(): void => setTypingImage(false)}
              onKeyDown={(e): void => {
                if (e.key === 'Enter') setTypingImage(false);
              }}
            />
          )
        }
      />
    );
  };
  // Issue #1490 (UX audit CAT-11): no heading that says "SEO" again under the SEO tab — the tab
  // names the panel. The fields are chunked by where they show (Miller): in search results, and
  // when the page is shared. Two kit `EditorSection`s, `h2`, the editor's one section style.
  return (
    <div className="space-y-(--section-gap)">
      {GROUPS.map((group) => (
        <EditorSection key={group.key} id={`product-seo-${group.key}`} title={t(`productSeo.${group.key}.title`)}>
          <ScopedFieldGrid>{group.fields.map(renderField)}</ScopedFieldGrid>
        </EditorSection>
      ))}
      {read.directives ? (
        <ProductIndexingGroup
          productId={productId}
          scope={scope}
          directives={read.directives}
          staged={staged}
          onStage={(field, op): void => onStage(field, op)}
          readOnly={readOnly}
          errors={errors}
          version={version}
        />
      ) : null}
    </div>
  );
}

/** The zone renderer reads a contribution's default export (feature 091, FR-013). */
export default ProductSeoSection;
