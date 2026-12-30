import { useId, useState, type ReactNode } from 'react';
import { ApiError, apiClient, toAbsoluteAssetUrl } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, EditorSection, InlineStatus, MultiSelect } from '@endora-commerce/admin-kit/ui';
import { ImmediateBadge } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { RowApplyButton } from './RowApplyButton.js';

export interface VariantOfImages {
  readonly id: string;
  readonly label: string;
  readonly galleryItemIds: readonly string[];
}

export interface ImageOfVariants {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Which variants an image of the product shows — issue #377. A variant with images of its own shows
 * those in the shop and in feeds, one without shows the whole gallery, so the section names both the
 * images no variant uses and the variants without an image. Each row writes at once, for as many
 * variants as are chosen; "All variants" is one press and one write.
 */
export function ProductVariantImagesSection({
  productId,
  images,
  variants,
  readOnly,
  onChanged,
}: {
  productId: string;
  /** In the order of the gallery. */
  images: readonly ImageOfVariants[];
  variants: readonly VariantOfImages[];
  readOnly: boolean;
  onChanged: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('catalog');
  const [drafts, setDrafts] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const write = async (image: ImageOfVariants, variantIds: readonly string[]): Promise<void> => {
    setSaving(image.id);
    setError(null);
    setInfo(null);
    try {
      await apiClient.put(
        `/api/v1/admin/catalog/products/${encodeURIComponent(productId)}/gallery/${encodeURIComponent(image.id)}/variants`,
        { variantIds },
      );
      await onChanged();
      setDrafts((held) => new Map([...held].filter(([id]) => id !== image.id)));
      setInfo(t('productEditor.variantImages.success', { image: image.name }));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('productEditor.variantImages.error'));
    } finally {
      setSaving(null);
    }
  };

  const withoutImage = variants.filter(({ galleryItemIds }) => galleryItemIds.length === 0);
  const anyChosen = withoutImage.length < variants.length;
  return (
    <EditorSection
      title={
        <>
          {t('productEditor.variantImages.title')}
          {readOnly ? null : <ImmediateBadge />}
        </>
      }
      description={t('productEditor.variantImages.help')}
    >
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <InlineStatus>{info}</InlineStatus>
      {images.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('productEditor.variantImages.noImages')}</p>
      ) : (
        <ul className="divide-y">
          {images.map((image) => {
            const stored = variants.filter(({ galleryItemIds }) => galleryItemIds.includes(image.id)).map(({ id }) => id);
            return (
              <ImageRow
                key={image.id}
                image={image}
                variants={variants}
                stored={stored}
                chosen={drafts.get(image.id) ?? stored}
                readOnly={readOnly}
                saving={saving}
                onChoose={(ids): void => setDrafts((held) => new Map(held).set(image.id, ids))}
                onWrite={(ids): void => void write(image, ids)}
              />
            );
          })}
        </ul>
      )}
      {anyChosen && withoutImage.length > 0 ? (
        <div className="border-t pt-4 text-sm">
          <p>{t('productEditor.variantImages.withoutImage')}</p>
          <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5 text-muted-foreground">
            {withoutImage.map(({ id, label }) => (
              <li key={id}>{label}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </EditorSection>
  );
}

function ImageRow({
  image,
  variants,
  stored,
  chosen,
  readOnly,
  saving,
  onChoose,
  onWrite,
}: {
  image: ImageOfVariants;
  variants: readonly VariantOfImages[];
  stored: readonly string[];
  chosen: readonly string[];
  readOnly: boolean;
  /** The image a write is running for. */
  saving: string | null;
  onChoose: (variantIds: string[]) => void;
  onWrite: (variantIds: readonly string[]) => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const noteId = useId();
  const all = variants.map(({ id }) => id);
  const names = variants.filter(({ id }) => stored.includes(id)).map(({ label }) => label);
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <img src={toAbsoluteAssetUrl(image.url)} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded border object-contain" />
      <div className="min-w-0 flex-1 basis-48 text-sm">
        <p className="break-words">{image.name}</p>
        <p id={noteId} className="text-xs text-muted-foreground">
          {stored.length === 0
            ? t('productEditor.variantImages.none')
            : stored.length === all.length
              ? t('productEditor.variantImages.all')
              : names.length > 3
                ? t('productEditor.variantImages.some', { count: String(names.length), total: String(all.length) })
                : names.join('; ')}
        </p>
      </div>
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <MultiSelect
            className="w-56"
            options={variants.map(({ id, label }) => ({ value: id, label }))}
            selected={[...chosen]}
            onChange={onChoose}
            placeholder={t('productEditor.variantImages.choose')}
            ariaLabel={t('productEditor.variantImages.chooseFor', { image: image.name })}
            ariaDescribedBy={noteId}
            disabled={saving !== null}
            searchable
            searchPlaceholder={t('productEditor.variantImages.search')}
          />
          <RowApplyButton
            text={t('productEditor.variantImages.apply')}
            label={t('productEditor.variantImages.applyFor', { image: image.name })}
            busy={saving === image.id}
            disabled={saving !== null || same(chosen, stored)}
            onApply={(): void => onWrite(chosen)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('productEditor.variantImages.setAllFor', { image: image.name })}
            disabled={saving !== null || stored.length === all.length}
            onClick={(): void => onWrite(all)}
          >
            {t('productEditor.variantImages.setAll')}
          </Button>
        </div>
      )}
    </li>
  );
}
