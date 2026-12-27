import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  productVariantLevelsResponseSchema,
  type ProductVariantLevelsResponse,
  type ShareProductStockResponse,
  type Warehouse,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { ImmediateBadge, ModalDialog, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  Button,
  EditorSection,
  InlineStatus,
  Input,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { RowApplyButton } from './RowApplyButton.js';

type VariantStock = ProductVariantLevelsResponse['data'];

/** A typed quantity, or `null` when nothing usable is typed. */
function quantityOf(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.envelope.error.message : fallback);

/**
 * The stock of each variant of a product — issue #3558.
 *
 * Until somebody gives one variant a quantity, all of them use the product's own stock. The first
 * quantity changes that for every variant and every warehouse, so it is asked about before it is
 * written; the way back asks how many pieces there are, because the product's own quantity counted
 * nowhere meanwhile and may be long out of date.
 *
 * Each row writes at once, as the rows of *Stock by warehouse* do.
 */
export function ProductVariantStockSection({
  productId,
  warehouses,
  productOnHand,
  editable,
  onChanged,
}: {
  productId: string;
  warehouses: readonly Warehouse[];
  /** What the product has now, over all warehouses. */
  productOnHand: number;
  editable: boolean;
  /** The product's totals, or the way it counts its stock, changed. */
  onChanged: () => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const { confirm, confirmDialog } = useConfirmDialog();
  const status = useInlineStatus();
  const tableRef = useRef<HTMLDivElement>(null);
  const [stock, setStock] = useState<VariantStock | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [saving, setSaving] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await apiClient.get<unknown>(`/api/v1/admin/inventory/products/${productId}/variant-levels`);
      setStock(productVariantLevelsResponseSchema.parse(response).data);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [productId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (loadFailed) {
    return (
      <EditorSection title={t('inventoryTab.variants.title')}>
        <Alert variant="destructive">{t('inventoryTab.variants.loadError')}</Alert>
      </EditorSection>
    );
  }
  const warehouse = warehouses.find((w) => w.id === chosen) ?? warehouses[0];
  if (stock === null || warehouse === undefined) return null;
  const perVariant = stock.stockMode === 'per_variant';

  const apply = async (variant: VariantStock['variants'][number], onHand: number): Promise<void> => {
    if (!perVariant) {
      const agreed = await confirm({
        title: t('inventoryTab.variants.switchTitle'),
        message: (
          <>
            {t('inventoryTab.variants.switchBody', { onHand: productOnHand.toLocaleString() })}
            {stock.movableReserved > 0 ? ` ${t('inventoryTab.variants.switchReserved', { count: stock.movableReserved })}` : ''}
          </>
        ),
        confirmLabel: t('inventoryTab.variants.switchConfirm'),
      });
      if (!agreed) return;
    }
    setSaving(variant.variantId);
    setError(null);
    status.clear();
    try {
      await apiClient.put('/api/v1/admin/inventory/levels', {
        productId,
        variantId: variant.variantId,
        warehouseId: warehouse.id,
        onHand,
      });
      setDrafts((previous) => {
        const next = new Map(previous);
        next.delete(`${variant.variantId}:${warehouse.id}`);
        return next;
      });
      await load();
      onChanged();
      status.show(t('inventoryTab.variants.saved', { variant: variant.label, warehouse: warehouse.name, value: onHand }));
    } catch (err) {
      setError(messageOf(err, t('inventoryTab.error.save')));
    } finally {
      setSaving(null);
    }
  };

  const shared = async (zeroed: ShareProductStockResponse['data']['zeroedWarehouses']): Promise<void> => {
    setSharing(false);
    setDrafts(new Map());
    await load();
    onChanged();
    status.show(
      zeroed.length === 0
        ? t('inventoryTab.variants.shared')
        : t('inventoryTab.variants.sharedZeroed', { warehouses: zeroed.map((w) => w.name).join(', ') }),
    );
  };

  return (
    <EditorSection
      title={
        <>
          {t('inventoryTab.variants.title')}
          {editable ? <ImmediateBadge /> : null}
        </>
      }
      description={perVariant ? t('inventoryTab.variants.perVariantHelp') : t('inventoryTab.variants.sharedHelp')}
      action={<InlineStatus {...status.props} />}
    >
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      {stock.variants.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('inventoryTab.variants.none')}</p>
      ) : (
        <div ref={tableRef} tabIndex={-1} className="space-y-3 outline-none">
          {warehouses.length > 1 ? (
            <div className="max-w-72 space-y-1">
              <Label htmlFor={`variant-stock-warehouse-${productId}`}>{t('inventoryTab.column.warehouse')}</Label>
              <Select
                id={`variant-stock-warehouse-${productId}`}
                value={warehouse.id}
                onChange={(event): void => setChosen(event.target.value)}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('inventoryTab.variants.column.variant')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.column.onHand')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.variants.column.reserved')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.column.newValue')}</TableHead>
                <TableHead className="w-[1%]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {stock.variants.map((variant) => {
                const level = variant.levels.find((l) => l.warehouseId === warehouse.id);
                const current = level?.onHand ?? 0;
                const key = `${variant.variantId}:${warehouse.id}`;
                const draft = drafts.get(key) ?? (perVariant ? String(current) : '');
                const quantity = quantityOf(draft);
                const names = { variant: variant.label, warehouse: warehouse.name };
                return (
                  <TableRow key={variant.variantId}>
                    <TableCell>
                      {variant.label}
                      {variant.label === variant.sku ? null : (
                        <div className="font-mono text-xs text-muted-foreground">{variant.sku}</div>
                      )}
                    </TableCell>
                    {/* While the stock is shared a variant's own figures count nowhere, so none is shown. */}
                    <TableCell className="text-right tabular-nums">{perVariant ? current.toLocaleString() : '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {perVariant ? (level?.reserved ?? 0).toLocaleString() : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        className="ml-auto w-24 text-right"
                        type="number"
                        min="0"
                        aria-label={t('inventoryTab.variants.newValueFor', names)}
                        value={draft}
                        onChange={(event): void => setDrafts((previous) => new Map(previous).set(key, event.target.value))}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <RowApplyButton
                        label={t('inventoryTab.variants.applyFor', names)}
                        text={t('inventoryTab.action.apply')}
                        busy={saving === variant.variantId}
                        disabled={saving !== null || quantity === null || (perVariant && quantity === current)}
                        onApply={(): void => {
                          if (quantity !== null) void apply(variant, quantity);
                        }}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {perVariant && editable ? (
        <Button type="button" variant="outline" size="sm" disabled={saving !== null} onClick={(): void => setSharing(true)}>
          {t('inventoryTab.variants.share')}
        </Button>
      ) : null}
      {sharing ? (
        <ShareStockDialog
          productId={productId}
          warehouses={warehouses}
          stock={stock}
          finalFocusRef={tableRef}
          onClose={(): void => setSharing(false)}
          onShared={(zeroed): void => void shared(zeroed)}
        />
      ) : null}
      {confirmDialog}
    </EditorSection>
  );
}

/** Asks what the product has in each warehouse, offering what its variants have together. */
function ShareStockDialog({
  productId,
  warehouses,
  stock,
  finalFocusRef,
  onClose,
  onShared,
}: {
  productId: string;
  warehouses: readonly Warehouse[];
  stock: VariantStock;
  finalFocusRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onShared: (zeroed: ShareProductStockResponse['data']['zeroedWarehouses']) => void;
}): ReactNode {
  const t = useTranslation('catalog');
  const formId = `share-stock-${productId}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<ReadonlyMap<string, string>>(() => {
    const total = new Map(warehouses.map((w) => [w.id, 0]));
    for (const level of stock.variants.flatMap((variant) => variant.levels)) {
      if (total.has(level.warehouseId)) total.set(level.warehouseId, total.get(level.warehouseId)! + level.onHand);
    }
    return new Map([...total].map(([id, onHand]) => [id, String(onHand)]));
  });
  const levels = warehouses.map((w) => ({ warehouseId: w.id, onHand: quantityOf(values.get(w.id) ?? '') }));
  const complete = levels.every((level) => level.onHand !== null);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // The dialog sits inside the editor's own form.
    event.stopPropagation();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiClient.post<ShareProductStockResponse>(`/api/v1/admin/inventory/products/${productId}/share-stock`, { levels });
      onShared(response.data.zeroedWarehouses);
    } catch (err) {
      setError(messageOf(err, t('inventoryTab.error.save')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('inventoryTab.variants.shareTitle')}
      busy={busy}
      onClose={onClose}
      finalFocusRef={finalFocusRef}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('productEditor.urlKeys.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || !complete} aria-busy={busy ? true : undefined}>
            {t('inventoryTab.variants.shareConfirm')}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={(event): void => void submit(event)}>
        <p className="text-sm">{t('inventoryTab.variants.shareBody')}</p>
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {warehouses.map((w) => (
          <div key={w.id} className="flex items-center justify-between gap-4">
            <Label htmlFor={`${formId}-${w.id}`}>{w.name}</Label>
            <Input
              id={`${formId}-${w.id}`}
              className="w-28 text-right"
              type="number"
              min="0"
              value={values.get(w.id) ?? ''}
              onChange={(event): void => setValues((previous) => new Map(previous).set(w.id, event.target.value))}
            />
          </div>
        ))}
      </form>
    </ModalDialog>
  );
}
