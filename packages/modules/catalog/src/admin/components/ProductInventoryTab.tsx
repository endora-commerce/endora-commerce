import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type {
  FulfilmentStrategy,
  GlobalOnlyProductFields,
  SettingDto,
  StockLevelRow,
  Warehouse,
} from '@endora-commerce/contracts';
import { ApiError, apiClient, formatNumber, useAuth, useSurfaceVisibility } from '@endora-commerce/admin-kit/lib';
import { FulfilmentStrategyPicker, ImmediateBadge } from '@endora-commerce/admin-kit/components';
import type { FulfilmentStrategyValue } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  EditorSection,
  InlineStatus,
  Input,
  SettingRow,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { useProductEditor, withoutStockDrafts, withStockDraft } from './editor/editor-context.js';
import { ProductVariantStockSection, stockOutdated } from './ProductVariantStockSection.js';
import { RowApplyButton } from './RowApplyButton.js';

/**
 * Read one setting by code (feature 091, P6).
 *
 * The request is built here rather than through `settings`' own admin API
 * client: that client is another module's **code**, which is what the
 * cross-module ledger recorded, while `/api/v1/admin/settings/:code` and
 * `SettingDto` are an HTTP path and a `@endora-commerce/contracts` type that
 * both sides already compile. That is the exit P2 established and
 * `admin-kit-surface.md` R6 records — one `GET` out of that client's eleven
 * methods, and no dependency on the owner's code.
 */
/**
 * Issue #3898 — the "Sent, not yet taken off" figure. Where pieces are sent and the reader may settle
 * them, it links to the screen that settles the stock of orders sent before the 0.118.0 upgrade.
 */
function SentFigure({ count, canSettle }: { count: number; canSettle: boolean }): ReactNode {
  const t = useTranslation('catalog');
  const { language } = useTranslationContext();
  const figure = formatNumber(count, language);
  if (count === 0 || !canSettle) return figure;
  return (
    <Link className="underline underline-offset-2" to="/orders/stock-settlement" aria-label={t('inventoryTab.sentSettleLink', { count: figure })}>
      {figure}
    </Link>
  );
}

function readSetting(code: string): Promise<SettingDto> {
  return apiClient.get<SettingDto>(`/api/v1/admin/settings/${encodeURIComponent(code)}`);
}

interface RosterResponse {
  items: StockLevelRow[];
}
interface WarehousesResponse {
  items: Warehouse[];
}
interface SetStockResponse {
  data: { before: number; after: number; productId: string; warehouseId: string };
}
type ThresholdMode = 'cumulative' | 'per_warehouse';
/** Issue #3841 — a warehouse's reserved pieces, split by whether their order is already sent. */
interface Reserved {
  reserved: number;
  notSent: number;
  sent: number;
}
const reservedOf = (row: StockLevelRow | undefined): Map<string, Reserved> =>
  new Map((row?.perWarehouse ?? []).map((pw) => [pw.warehouseId, { reserved: pw.reserved, notSent: pw.reservedNotSent, sent: pw.reservedSent }]));
const NONE_RESERVED: Reserved = { reserved: 0, notSent: 0, sent: 0 };
/** Sentinel for the load failure without a server message; see `refresh`. */
const LOAD_FAILED = Symbol('inventoryTab.error.load');

/** The product-row settings this tab stages into the editor's one Save (feature 180, FR-025). */
type RowField = Extract<
  keyof GlobalOnlyProductFields,
  | 'manageStock'
  | 'backorderEnabled'
  | 'lowStockThreshold'
  | 'lowStockThresholdMode'
  | 'fulfilmentStrategy'
  | 'fulfilmentStrategyWarehouseOrder'
>;

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/** The role whose reach is some of the customers (`organizations`' admin tenant scope). */
const SCOPED_ROLE_CODE = 'sales_representative';

/**
 * Per-product Inventory tab — feature 010 / US2.
 *
 * Two threshold modes:
 *   - `cumulative` (default): one product-level threshold against the
 *     summed on-hand across every warehouse holding the product.
 *   - `per_warehouse`: each warehouse evaluated against its own threshold
 *     (per-(product, warehouse) row, falling back to the warehouse default).
 *
 * **Feature 180 (FR-025, owner ruling OQ-7 = B).** The product-row settings —
 * stock management, backorders, the low-stock threshold and its mode, the
 * fulfilment strategy — are staged Global cells (`product:<field>`) of the
 * product editor's own write: the one Save sends them in its
 * `PUT …/scoped-values` (`changes.product`), which the scoped-values contract
 * already carries (research R22). They are read from the editor's scoped read,
 * not from a second product request. Per-warehouse stock levels and thresholds
 * stay immediate — each its own audited `inventory` write — under an
 * "Applies immediately" badge.
 *
 * **Issue #1454 (UX audit CAT-01).** Because those rows write at once, each has
 * an `outline` "Apply" rather than a filled "Save": the editor's one Save stays
 * the only primary on the page (Von Restorff, DS-07 #1441). Every row input is
 * named after its warehouse, the row's button says busy while its write is in
 * flight, a result is announced through an always-mounted `InlineStatus`, and a
 * failure is an `Alert`. Stock tracking is a positive "Track stock" switch.
 */
export function ProductInventoryTab({ productId, editable = true }: { productId: string; editable?: boolean }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('catalog');
  const isVisible = useSurfaceVisibility();
  // Issue #3898 — whoever may settle orders sent before the upgrade is led there from the sent figure.
  // The settlement covers every customer, so an administrator who sees only some is refused there,
  // and is not led there: the backend's rule (`organizations`' admin tenant scope) by its role code.
  const seesEveryCustomer = (useAuth().me?.role?.code ?? SCOPED_ROLE_CODE) !== SCOPED_ROLE_CODE;
  const canSettle = isVisible({ requiredPermission: 'inventory:write' }) && seesEveryCustomer;
  const editor = useProductEditor();
  const saved = editor.state.data?.product ?? null;
  /** The value a product-row setting has on the page: staged, else saved. */
  const valueOf = <F extends RowField>(field: F): GlobalOnlyProductFields[F] | null => {
    const op = editor.state.staged.get(`product:${field}`);
    if (op?.op === 'set') return op.value as GlobalOnlyProductFields[F];
    return (saved?.[field] ?? null) as GlobalOnlyProductFields[F] | null;
  };
  /** Stage a product-row setting; setting it back to the saved value unstages it. */
  const stage = (field: RowField, value: unknown): void => {
    const path = `product:${field}`;
    editor.dispatch({
      type: 'stage',
      path,
      op: saved !== null && sameValue(value, saved[field]) ? undefined : { op: 'set', value },
    });
  };
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [perWarehouse, setPerWarehouse] = useState<Map<string, number>>(new Map());
  const [perWarehouseThreshold, setPerWarehouseThreshold] = useState<
    Map<string, number | null>
  >(new Map());
  const [reserved, setReserved] = useState<Map<string, Reserved>>(new Map());
  const { stockDrafts, setStockDrafts } = editor;
  /** Each variant has its own stock, so a quantity set for the product would not count (issue #3558). */
  const [perVariant, setPerVariant] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | typeof LOAD_FAILED | null>(null);
  const status = useInlineStatus();
  const [saving, setSaving] = useState<string | null>(null);
  const [savingThreshold, setSavingThreshold] = useState<string | null>(null);
  const [allowNegativeGlobal, setAllowNegativeGlobal] = useState(false);
  const manageStock = valueOf('manageStock') ?? true;
  const backorderEnabled = valueOf('backorderEnabled') ?? false;
  const mode: ThresholdMode = valueOf('lowStockThresholdMode') ?? 'cumulative';
  const threshold = valueOf('lowStockThreshold');
  const lowStockThreshold = threshold === null || threshold === undefined ? '' : String(threshold);
  const fulfilment: FulfilmentStrategyValue = {
    strategy: (valueOf('fulfilmentStrategy') ?? null) as FulfilmentStrategy | null,
    warehouseOrder: valueOf('fulfilmentStrategyWarehouseOrder') ?? [],
  };

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const [whRes, rosterRes, allowNegativeSetting] = await Promise.all([
        apiClient.get<WarehousesResponse>('/api/v1/admin/warehouses?activeOnly=true&pageSize=200'),
        apiClient.get<RosterResponse>(`/api/v1/admin/inventory/levels?productId=${productId}`),
        readSetting('inventory.allow_negative_stock').catch(() => null),
      ]);
      setWarehouses(whRes.items);
      const onHandMap = new Map<string, number>();
      const thresholdMap = new Map<string, number | null>();
      const row = rosterRes.items[0];
      setPerVariant(row?.stockMode === 'per_variant');
      if (row) {
        for (const pw of row.perWarehouse) {
          onHandMap.set(pw.warehouseId, pw.onHand);
          thresholdMap.set(pw.warehouseId, pw.lowStockThreshold);
        }
      }
      setPerWarehouse(onHandMap);
      setReserved(reservedOf(row));
      setPerWarehouseThreshold(thresholdMap);
      if (allowNegativeSetting) {
        const effective = allowNegativeSetting.globalValue ?? allowNegativeSetting.defaultValue;
        setAllowNegativeGlobal(effective === true);
      }
    } catch (err) {
      // A key, not `t(…)`: translating here would put `t` in this callback's dependencies, and a
      // late-arriving bundle would refetch and drop the operator's drafts. Translated at render.
      setError(err instanceof ApiError ? err.envelope.error.message : LOAD_FAILED);
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** The figures again after a variant's stock changed. */
  const refreshFigures = useCallback(async (): Promise<void> => {
    try {
      const roster = await apiClient.get<RosterResponse>(`/api/v1/admin/inventory/levels?productId=${productId}`);
      const row = roster.items[0];
      setPerVariant(row?.stockMode === 'per_variant');
      setPerWarehouse(new Map((row?.perWarehouse ?? []).map((pw) => [pw.warehouseId, pw.onHand])));
      setReserved(reservedOf(row));
    } catch {
      setError(LOAD_FAILED);
    }
  }, [productId]);

  const [variantsReload, setVariantsReload] = useState(0);
  /** Somebody else changed how the product counts its stock: read it all again. */
  const variantsChanged = async (): Promise<void> => {
    setVariantsReload((count) => count + 1);
    await refreshFigures();
  };

  const totalOnHand = useMemo(() => {
    let s = 0;
    for (const v of perWarehouse.values()) s += v;
    return s;
  }, [perWarehouse]);
  const totalReserved = useMemo(() => {
    let s = 0;
    for (const v of reserved.values()) s += v.reserved;
    return s;
  }, [reserved]);
  const productSent = useMemo(() => new Map([...reserved].map(([warehouseId, r]) => [warehouseId, r.sent])), [reserved]);

  const setFulfilment = (next: FulfilmentStrategyValue): void => {
    stage('fulfilmentStrategy', next.strategy);
    stage('fulfilmentStrategyWarehouseOrder', next.strategy === 'defined_order' ? next.warehouseOrder : null);
  };

  const setLowStockThreshold = (text: string): void => {
    const trimmed = text.trim();
    stage('lowStockThreshold', trimmed === '' ? null : Math.max(0, Number.parseInt(trimmed, 10) || 0));
  };

  /** A threshold draft as the value it would write: empty is "inherit", anything else a non-negative integer. */
  const thresholdFromDraft = (raw: string): number | null => {
    const trimmed = raw.trim();
    return trimmed === '' ? null : Math.max(0, Number.parseInt(trimmed, 10) || 0);
  };
  const onHandText = (warehouseId: string): string => String(perWarehouse.get(warehouseId) ?? 0);
  const thresholdText = (warehouseId: string): string => String(perWarehouseThreshold.get(warehouseId) ?? '');
  const onHandFromDraft = (raw: string): number => Math.max(0, Number.parseInt(raw, 10) || 0);

  const handleSaveWarehouseThreshold = async (warehouse: Warehouse): Promise<void> => {
    const warehouseId = warehouse.id;
    const threshold = thresholdFromDraft(stockDrafts.get(`threshold:${warehouseId}`) ?? thresholdText(warehouseId));
    setSavingThreshold(warehouseId);
    setError(null);
    status.clear();
    try {
      await apiClient.put('/api/v1/admin/inventory/warehouse-low-stock-thresholds', {
        productId,
        thresholds: [{ warehouseId, threshold }],
      });
      setPerWarehouseThreshold((prev) => {
        const next = new Map(prev);
        next.set(warehouseId, threshold);
        return next;
      });
      setStockDrafts((previous) => withoutStockDrafts(previous, (key) => key === `threshold:${warehouseId}`));
      status.show(t('inventoryTab.lowStock.perWarehouseSaved', { warehouse: warehouse.name }));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.envelope.error.message
          : t('inventoryTab.lowStock.error'),
      );
    } finally {
      setSavingThreshold(null);
    }
  };

  const handleSave = async (warehouse: Warehouse): Promise<void> => {
    const warehouseId = warehouse.id;
    const onHand = onHandFromDraft(stockDrafts.get(`stock:${warehouseId}`) ?? onHandText(warehouseId));
    setSaving(warehouseId);
    setError(null);
    status.clear();
    try {
      const res = await apiClient.put<SetStockResponse>('/api/v1/admin/inventory/levels', {
        productId,
        warehouseId,
        onHand,
        expectedStockMode: 'shared',
      });
      setPerWarehouse((prev) => {
        const next = new Map(prev);
        next.set(warehouseId, res.data.after);
        return next;
      });
      setStockDrafts((previous) => withoutStockDrafts(previous, (key) => key === `stock:${warehouseId}`));
      status.show(t('inventoryTab.success.save', { warehouse: warehouse.name, value: res.data.after }));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('inventoryTab.error.save'));
      if (stockOutdated(err)) await variantsChanged();
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('inventoryTab.loading')}
      </p>
    );
  }

  return (
    // Issue #1488 (CAT-06): sections of the editor's card, not cards inside it. A fragment, so
    // they are siblings of the tab's other sections and take the rule between them.
    <>
      <EditorSection title={t('inventoryTab.stockMgmt.title')}>
        {/* A positive state, not "Disable stock management" checked when it is off (Mental Model). */}
        <SettingRow label={t('inventoryTab.stockMgmt.trackStock')}>
          <Switch checked={manageStock} onCheckedChange={(next): void => stage('manageStock', next)} />
        </SettingRow>
        <SettingRow
          label={t('inventoryTab.stockMgmt.backorder')}
          description={
            !allowNegativeGlobal
              ? t('inventoryTab.stockMgmt.backorderGloballyDisabled')
              : !manageStock
                ? t('inventoryTab.stockMgmt.backorderUnmanaged')
                : t('inventoryTab.stockMgmt.backorderHelp')
          }
        >
          {/* The reason it is unavailable is the row's description, already on screen. */}
          <Switch
            checked={backorderEnabled}
            disabled={!manageStock || !allowNegativeGlobal}
            onCheckedChange={(next): void => stage('backorderEnabled', next)}
          />
        </SettingRow>
      </EditorSection>

      <EditorSection title={t('inventoryTab.lowStock.title')}>
        {/* Issue #1492 (CAT-17): one radio group, named by its section, so the choice says what
            it is about; each label is the whole target (Fitts). */}
        <div role="radiogroup" aria-label={t('inventoryTab.lowStock.title')} className="mb-3 flex flex-wrap gap-4">
          {(['cumulative', 'per_warehouse'] as const).map((value) => (
            <label key={value} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                className="size-4 accent-primary"
                name={`low-stock-mode-${productId}`}
                checked={mode === value}
                onChange={(): void => stage('lowStockThresholdMode', value)}
              />
              {value === 'cumulative'
                ? t('inventoryTab.lowStock.modeCumulative')
                : t('inventoryTab.lowStock.modePerWarehouse')}
            </label>
          ))}
        </div>

        {mode === 'cumulative' ? (
          <div className="space-y-1">
            <Input
              className="max-w-56"
              type="number"
              min="0"
              aria-label={t('inventoryTab.lowStock.title')}
              aria-describedby={`low-stock-help-${productId}`}
              value={lowStockThreshold}
              placeholder={t('inventoryTab.lowStock.placeholder')}
              onChange={(e): void => setLowStockThreshold(e.target.value)}
            />
            <p id={`low-stock-help-${productId}`} className="text-xs text-muted-foreground">
              {t('inventoryTab.lowStock.help')}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('inventoryTab.lowStock.perWarehouseHelp')}</p>
        )}
      </EditorSection>

      <EditorSection title={t('inventoryTab.fulfilment.title')}>
        <FulfilmentStrategyPicker
          value={fulfilment}
          onChange={setFulfilment}
          warehouses={warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name }))}
          allowInherit
          idPrefix={`product-${productId}`}
        />
      </EditorSection>

      {error ? (
        <Alert variant="destructive">{error === LOAD_FAILED ? t('inventoryTab.error.load') : error}</Alert>
      ) : null}

      {/* Per-warehouse stock and thresholds write at once, each its own audited command. The
          stock summary is the section's stat line, not a box of its own (#1488). */}
      <EditorSection
        title={
          <>
            {t('inventoryTab.table.title')}
            {editable ? <ImmediateBadge /> : null}
          </>
        }
        description={t('inventoryTab.summary.lineReserved', {
          onHand: formatNumber(totalOnHand, language),
          reserved: formatNumber(totalReserved, language),
          available: formatNumber(totalOnHand - totalReserved, language),
          warehouses: String(warehouses.length),
        })}
        // Mounted before it has text, so the result of a row's Apply is announced (WCAG 4.1.3).
        action={<InlineStatus {...status.props} />}
      >
        {perVariant ? (
          <Alert id={`product-${productId}-per-variant`}>{t('inventoryTab.perVariant')}</Alert>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('inventoryTab.column.warehouse')}</TableHead>
              <TableHead>{t('inventoryTab.column.code')}</TableHead>
              <TableHead className="text-right">{t('inventoryTab.column.onHand')}</TableHead>
              <TableHead className="text-right">{t('inventoryTab.column.reservedNotSent')}</TableHead>
              <TableHead className="text-right">{t('inventoryTab.column.reservedSent')}</TableHead>
              <TableHead className="text-right">{t('inventoryTab.column.available')}</TableHead>
              <TableHead className="text-right">{t('inventoryTab.column.newValue')}</TableHead>
              <TableHead className="w-[1%]" />
              {mode === 'per_warehouse' ? (
                <>
                  <TableHead className="text-right">{t('inventoryTab.column.threshold')}</TableHead>
                  <TableHead className="w-[1%]" />
                </>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {warehouses.map((w) => {
              const current = perWarehouse.get(w.id) ?? 0;
              const resolvedThreshold = perWarehouseThreshold.get(w.id) ?? null;
              const draftValue = stockDrafts.get(`threshold:${w.id}`) ?? thresholdText(w.id);
              const onHandDraft = (perVariant ? undefined : stockDrafts.get(`stock:${w.id}`)) ?? onHandText(w.id);
              const stockChanged = onHandFromDraft(onHandDraft) !== current;
              const thresholdChanged = thresholdFromDraft(draftValue) !== resolvedThreshold;
              const held = reserved.get(w.id) ?? NONE_RESERVED;
              const available = current - held.reserved;
              // Issue #3841 — what to type after counting the shelf, only where a quantity can be typed.
              const hintId = !perVariant && held.sent > 0 ? `product-${productId}-sent-${w.id}` : null;
              const describedBy = [perVariant ? `product-${productId}-per-variant` : null, hintId].filter(Boolean).join(' ');
              return (
                <TableRow key={w.id}>
                  <TableCell>{w.name}</TableCell>
                  <TableCell className="font-mono text-xs">{w.code}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(current, language)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(held.notSent, language)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <SentFigure count={held.sent} canSettle={canSettle} />
                  </TableCell>
                  <TableCell className={`text-right tabular-nums${available < 0 ? ' text-destructive' : ''}`}>
                    {formatNumber(available, language)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Input
                      className="ml-auto w-24 text-right"
                      type="number"
                      min="0"
                      aria-label={t('inventoryTab.column.newValueFor', { warehouse: w.name })}
                      value={onHandDraft}
                      disabled={perVariant}
                      {...(describedBy ? { 'aria-describedby': describedBy } : {})}
                      onChange={(e): void =>
                        setStockDrafts((previous) => withStockDraft(previous, `stock:${w.id}`, e.target.value, onHandText(w.id)))
                      }
                    />
                    {hintId ? (
                      <p id={hintId} className="ml-auto mt-1 max-w-56 text-xs text-muted-foreground">
                        {t('inventoryTab.hint.shelfPlusSent', { count: formatNumber(held.sent, language) })}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <RowApplyButton
                      label={t('inventoryTab.action.applyStockFor', { warehouse: w.name })}
                      text={t('inventoryTab.action.apply')}
                      busy={saving === w.id}
                      disabled={perVariant || !stockChanged}
                      onApply={(): void => { void handleSave(w); }}
                    />
                  </TableCell>
                  {mode === 'per_warehouse' ? (
                    <>
                      <TableCell className="text-right">
                        <Input
                          className="ml-auto w-28 text-right"
                          type="number"
                          min="0"
                          aria-label={t('inventoryTab.column.thresholdFor', { warehouse: w.name })}
                          value={draftValue}
                          placeholder={
                            resolvedThreshold != null
                              ? String(resolvedThreshold)
                              : t('inventoryTab.lowStock.perWarehousePlaceholder')
                          }
                          onChange={(e): void =>
                            setStockDrafts((previous) =>
                              withStockDraft(previous, `threshold:${w.id}`, e.target.value, thresholdText(w.id)),
                            )
                          }
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <RowApplyButton
                          label={t('inventoryTab.action.applyThresholdFor', { warehouse: w.name })}
                          text={t('inventoryTab.action.apply')}
                          busy={savingThreshold === w.id}
                          disabled={!thresholdChanged}
                          onApply={(): void => { void handleSaveWarehouseThreshold(w); }}
                        />
                      </TableCell>
                    </>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </EditorSection>
      {saved?.type === 'configurable' ? (
        <ProductVariantStockSection
          productId={productId}
          warehouses={warehouses}
          productOnHand={perWarehouse}
          productSent={productSent}
          editable={editable}
          drafts={stockDrafts}
          setDrafts={setStockDrafts}
          reloadKey={variantsReload}
          onChanged={(): void => void refreshFigures()}
        />
      ) : null}
    </>
  );
}
