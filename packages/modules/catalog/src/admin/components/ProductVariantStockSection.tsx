import { useCallback, useEffect, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from 'react';
import {
  productVariantLevelsResponseSchema,
  type ProductVariantLevelsResponse,
  type ShareProductStockResponse,
  type SplitProductStockResponse,
  type Warehouse,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, formatNumber } from '@endora-commerce/admin-kit/lib';
import { ImmediateBadge, ModalDialog } from '@endora-commerce/admin-kit/components';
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
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { withoutStockDrafts, withStockDraft, type StockDrafts } from './editor/editor-context.js';
import { RowApplyButton } from './RowApplyButton.js';

type VariantStock = ProductVariantLevelsResponse['data'];
type ZeroedWarehouses = ShareProductStockResponse['data']['zeroedWarehouses'];

/** A typed quantity, or `null` when nothing usable is typed. */
function quantityOf(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.envelope.error.message : fallback);

/** The product counts its stock another way than this screen shows. */
export const stockOutdated = (error: unknown): boolean =>
  error instanceof ApiError && ['STOCK_MODE_CHANGED', 'STOCK_VARIANTS_CHANGED'].includes(error.envelope.error.code);

/** `inventory` is switched off, or not installed. */
const inventoryIsOff = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 404 || error.envelope.error.code === 'MODULE_DISABLED');

/**
 * Issue #3841 — what to type after counting the shelf: an order's pieces stay reserved, and
 * counted on hand, after the order is sent. Shown only where pieces are sent and a quantity can be
 * typed; the input names it with `aria-describedby`.
 */
function SentHint({ id, count }: { id: string; count: number }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('catalog');
  return (
    <p id={id} className="ml-auto mt-1 max-w-56 text-xs text-muted-foreground">
      {t('inventoryTab.hint.shelfPlusSent', { count: formatNumber(count, language) })}
    </p>
  );
}

/**
 * The stock of each variant of a product — issue #3558.
 *
 * At first all variants use the product's own stock. Giving each its own changes that for every
 * variant and every warehouse, so one dialog takes the quantities of all of them and one request
 * writes them: written one by one, the others would be sold out meanwhile. The way back asks how many pieces there are, because the product's own quantity counted
 * nowhere meanwhile and may be long out of date.
 *
 * Each row writes at once, as the rows of *Stock by warehouse* do. With `inventory` switched off the
 * section is not there.
 */
export function ProductVariantStockSection({
  productId,
  warehouses,
  productOnHand,
  productSent,
  editable,
  drafts,
  setDrafts,
  reloadKey = 0,
  onChanged,
}: {
  productId: string;
  warehouses: readonly Warehouse[];
  /** What the product has now, by warehouse. */
  productOnHand: ReadonlyMap<string, number>;
  /** Issue #3841 — the product's reserved pieces of orders already sent, by warehouse. */
  productSent: ReadonlyMap<string, number>;
  editable: boolean;
  /** What is typed and not applied; the editor holds it. */
  drafts: StockDrafts;
  setDrafts: Dispatch<SetStateAction<StockDrafts>>;
  /** Another number reads the variants again. */
  reloadKey?: number;
  /** The product's totals, or the way it counts its stock, changed. */
  onChanged: () => void;
}): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('catalog');
  const status = useInlineStatus();
  const switchRef = useRef<HTMLButtonElement>(null);
  const [stock, setStock] = useState<VariantStock | null>(null);
  const [loadFailed, setLoadFailed] = useState<'off' | 'failed' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'split' | 'share' | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await apiClient.get<unknown>(`/api/v1/admin/inventory/products/${productId}/variant-levels`);
      setStock(productVariantLevelsResponseSchema.parse(response).data);
      setLoadFailed(null);
    } catch (err) {
      setLoadFailed(inventoryIsOff(err) ? 'off' : 'failed');
    }
  }, [productId]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  if (loadFailed === 'off') return null;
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
    setSaving(variant.variantId);
    setError(null);
    status.clear();
    try {
      await apiClient.put('/api/v1/admin/inventory/levels', {
        productId,
        variantId: variant.variantId,
        warehouseId: warehouse.id,
        onHand,
        expectedStockMode: 'per_variant',
      });
      setDrafts((previous) => withoutStockDrafts(previous, (key) => key === `variant:${variant.variantId}:${warehouse.id}`));
      await load();
      onChanged();
      status.show(t('inventoryTab.variants.saved', { variant: variant.label, warehouse: warehouse.name, value: onHand }));
    } catch (err) {
      setError(messageOf(err, t('inventoryTab.error.save')));
      if (stockOutdated(err)) {
        await load();
        onChanged();
      }
    } finally {
      setSaving(null);
    }
  };

  /** The product counts its stock another way: what was typed for the old one means nothing now. */
  const switched = async (to: 'split' | 'share', zeroed: ZeroedWarehouses): Promise<void> => {
    setDialog(null);
    setDrafts((previous) => withoutStockDrafts(previous, (key) => !key.startsWith('threshold:')));
    setError(null);
    await load();
    onChanged();
    const names = { warehouses: zeroed.map((w) => w.name).join(', ') };
    status.show(
      to === 'share'
        ? zeroed.length === 0
          ? t('inventoryTab.variants.shared')
          : t('inventoryTab.variants.sharedZeroed', names)
        : zeroed.length === 0
          ? t('inventoryTab.variants.split')
          : t('inventoryTab.variants.splitZeroed', names),
    );
  };
  /** Somebody else was first: show what is true now. */
  const outdated = async (message: string): Promise<void> => {
    setDialog(null);
    await load();
    onChanged();
    setError(message);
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
      ) : !perVariant ? null : (
        <div className="space-y-3">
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
                <TableHead className="text-right">{t('inventoryTab.column.reservedNotSent')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.column.reservedSent')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.column.available')}</TableHead>
                <TableHead className="text-right">{t('inventoryTab.column.newValue')}</TableHead>
                <TableHead className="w-[1%]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {stock.variants.map((variant) => {
                const level = variant.levels.find((l) => l.warehouseId === warehouse.id);
                const current = level?.onHand ?? 0;
                const key = `variant:${variant.variantId}:${warehouse.id}`;
                const draft = drafts.get(key) ?? String(current);
                const quantity = quantityOf(draft);
                const names = { variant: variant.label, warehouse: warehouse.name };
                const sent = level?.reservedSent ?? 0;
                const available = level?.available ?? 0;
                const hintId = sent > 0 ? `variant-stock-sent-${variant.variantId}-${warehouse.id}` : null;
                return (
                  <TableRow key={variant.variantId}>
                    <TableCell>
                      {variant.label}
                      {variant.label === variant.sku ? null : (
                        <div className="font-mono text-xs text-muted-foreground">{variant.sku}</div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(current, language)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(level?.reservedNotSent ?? 0, language)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(sent, language)}</TableCell>
                    <TableCell className={`text-right tabular-nums${available < 0 ? ' text-destructive' : ''}`}>
                      {formatNumber(available, language)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Input
                        className="ml-auto w-24 text-right"
                        type="number"
                        min="0"
                        aria-label={t('inventoryTab.variants.newValueFor', names)}
                        value={draft}
                        {...(hintId ? { 'aria-describedby': hintId } : {})}
                        onChange={(event): void => setDrafts((previous) => withStockDraft(previous, key, event.target.value, String(current)))}
                      />
                      {hintId ? <SentHint id={hintId} count={sent} /> : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <RowApplyButton
                        label={t('inventoryTab.variants.applyFor', names)}
                        text={t('inventoryTab.action.apply')}
                        busy={saving === variant.variantId}
                        disabled={saving !== null || quantity === null || quantity === current}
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
      {editable && stock.variants.length > 0 ? (
        <Button
          ref={switchRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={saving !== null}
          onClick={(): void => setDialog(perVariant ? 'share' : 'split')}
        >
          {t(perVariant ? 'inventoryTab.variants.share' : 'inventoryTab.variants.switch')}
        </Button>
      ) : null}
      {dialog === 'split' ? (
        <SplitStockDialog
          productId={productId}
          warehouses={warehouses}
          productOnHand={productOnHand}
          stock={stock}
          finalFocusRef={switchRef}
          onClose={(): void => setDialog(null)}
          onSplit={(zeroed): void => void switched('split', zeroed)}
          onOutdated={(message): void => void outdated(message)}
        />
      ) : null}
      {dialog === 'share' ? (
        <ShareStockDialog
          productId={productId}
          warehouses={warehouses}
          productSent={productSent}
          stock={stock}
          finalFocusRef={switchRef}
          onClose={(): void => setDialog(null)}
          onShared={(zeroed): void => void switched('share', zeroed)}
        />
      ) : null}
    </EditorSection>
  );
}

/**
 * Asks what each variant has in each warehouse, beside what the product has there now. An empty
 * field is 0; every variant needs one quantity at least, so that none is sold out by oversight.
 */
function SplitStockDialog({
  productId,
  warehouses,
  productOnHand,
  stock,
  finalFocusRef,
  onClose,
  onSplit,
  onOutdated,
}: {
  productId: string;
  warehouses: readonly Warehouse[];
  productOnHand: ReadonlyMap<string, number>;
  stock: VariantStock;
  finalFocusRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSplit: (zeroed: ZeroedWarehouses) => void;
  onOutdated: (message: string) => void;
}): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('catalog');
  const formId = `split-stock-${productId}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<ReadonlyMap<string, string>>(new Map());
  const typed = stock.variants.flatMap((variant) =>
    warehouses.flatMap((w) => {
      const text = values.get(`${variant.variantId}:${w.id}`) ?? '';
      return text.trim() === '' ? [] : [{ variantId: variant.variantId, warehouseId: w.id, onHand: quantityOf(text) }];
    }),
  );
  const levels = typed.flatMap((level) => (level.onHand === null ? [] : [{ ...level, onHand: level.onHand }]));
  const complete = levels.length === typed.length && stock.variants.every((variant) => levels.some((level) => level.variantId === variant.variantId));

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // The dialog sits inside the editor's own form.
    event.stopPropagation();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiClient.post<SplitProductStockResponse>(`/api/v1/admin/inventory/products/${productId}/split-stock`, { levels });
      onSplit(response.data.zeroedWarehouses);
    } catch (err) {
      const message = messageOf(err, t('inventoryTab.error.save'));
      if (stockOutdated(err)) {
        onOutdated(message);
        return;
      }
      setError(message);
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('inventoryTab.variants.switchTitle')}
      widthClassName="max-w-3xl"
      busy={busy}
      dismissOnScrim={false}
      onClose={onClose}
      finalFocusRef={finalFocusRef}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('productEditor.urlKeys.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || !complete} aria-busy={busy ? true : undefined}>
            {t('inventoryTab.variants.switchConfirm')}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={(event): void => void submit(event)}>
        <p className="text-sm">{t('inventoryTab.variants.switchBody')}</p>
        <p className="text-sm">{t('inventoryTab.variants.switchErp')}</p>
        {stock.movableReserved > 0 ? (
          <p className="text-sm">{t('inventoryTab.variants.switchReserved', { count: stock.movableReserved })}</p>
        ) : null}
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventoryTab.variants.column.variant')}</TableHead>
              {warehouses.map((w) => (
                <TableHead key={w.id} className="text-right">
                  {w.name}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {stock.variants.map((variant) => (
              <TableRow key={variant.variantId}>
                <TableCell>
                  {variant.label}
                  {variant.label === variant.sku ? null : <div className="font-mono text-xs text-muted-foreground">{variant.sku}</div>}
                </TableCell>
                {warehouses.map((w) => {
                  const key = `${variant.variantId}:${w.id}`;
                  const sent = variant.sentByWarehouse.find((entry) => entry.warehouseId === w.id)?.quantity ?? 0;
                  const hintId = sent > 0 ? `${formId}-sent-${variant.variantId}-${w.id}` : null;
                  return (
                    <TableCell key={w.id} className="text-right">
                      <Input
                        className="ml-auto w-24 text-right"
                        type="number"
                        min="0"
                        aria-label={t('inventoryTab.variants.newValueFor', { variant: variant.label, warehouse: w.name })}
                        value={values.get(key) ?? ''}
                        {...(hintId ? { 'aria-describedby': hintId } : {})}
                        onChange={(event): void => setValues((previous) => new Map(previous).set(key, event.target.value))}
                      />
                      {hintId ? <SentHint id={hintId} count={sent} /> : null}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
            <TableRow>
              <TableCell>{t('inventoryTab.variants.switchTotals')}</TableCell>
              {warehouses.map((w) => (
                <TableCell key={w.id} className="text-right tabular-nums">
                  {formatNumber(levels
                    .filter((level) => level.warehouseId === w.id)
                    .reduce((sum, level) => sum + level.onHand, 0), language)}
                  {' / '}
                  {formatNumber(productOnHand.get(w.id) ?? 0, language)}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
      </form>
    </ModalDialog>
  );
}

/** Asks what the product has in each warehouse, offering what its variants have together. */
function ShareStockDialog({
  productId,
  warehouses,
  productSent,
  stock,
  finalFocusRef,
  onClose,
  onShared,
}: {
  productId: string;
  warehouses: readonly Warehouse[];
  productSent: ReadonlyMap<string, number>;
  stock: VariantStock;
  finalFocusRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onShared: (zeroed: ZeroedWarehouses) => void;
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
        {warehouses.map((w) => {
          const sent = productSent.get(w.id) ?? 0;
          const hintId = sent > 0 ? `${formId}-sent-${w.id}` : null;
          return (
            <div key={w.id} className="space-y-1">
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor={`${formId}-${w.id}`}>{w.name}</Label>
                <Input
                  id={`${formId}-${w.id}`}
                  className="w-28 text-right"
                  type="number"
                  min="0"
                  value={values.get(w.id) ?? ''}
                  {...(hintId ? { 'aria-describedby': hintId } : {})}
                  onChange={(event): void => setValues((previous) => new Map(previous).set(w.id, event.target.value))}
                />
              </div>
              {hintId ? <SentHint id={hintId} count={sent} /> : null}
            </div>
          );
        })}
      </form>
    </ModalDialog>
  );
}
