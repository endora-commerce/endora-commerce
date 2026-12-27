import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { ORDER_MINIMUM_MAX, type PackagingUnitDto } from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import {
  Alert,
  AlertDescription,
  Button,
  EditorSection,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { parseOrderMinimumInput } from '../lib/order-minimum-input.js';
import { sectionTitle } from './editor/SectionBadge.js';
import { RowRemoveButton } from './editor/RowRemoveButton.js';
import { useConfirmRemoval } from './editor/confirm-removal.js';

type CellField = 'baseQuantity' | 'minOrderUnits';
const cellKey = (unitId: string, field: CellField): string => `${unitId}:${field}`;

function without(all: Readonly<Record<string, string>>, keys: readonly string[]): Readonly<Record<string, string>> {
  return keys.some((key) => key in all) ? Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key))) : all;
}

/**
 * Feature 043 — Packaging units editor, rendered inside the product card's
 * Inventory tab. Lets operators define named ordering units (e.g. "Paleta" =
 * 480 pieces): add / edit / remove / reorder, and pick one default. Calls the
 * catalog admin packaging-unit endpoints directly via `apiClient`, mirroring
 * the rest of the Inventory tab.
 *
 * Feature 155 (US2, FR-002) — each unit also carries an optional minimum number of that
 * unit per order (`minOrderUnits`), edited in its own column; empty clears it.
 *
 * Feature 174 (T101, T147; `contracts/editor-ui.md` §3, §11) — a unit's name is a scoped value
 * (`packagingUnit:<id>:name`) rendered by the host through `renderName` and saved with the
 * editor's one Save; everything else here (add, remove, reorder, base quantity, minimum,
 * default) runs at once as its own audited Command ("Applies immediately"), at Global only.
 * After each the host re-reads the packaging family (`onChanged`), keeping its staged changes.
 *
 * Issue #3426 — the table stays on screen while the units are read again, so focus stays where it
 * was, and a value that was not saved stays in its cell, marked and with its message, until it is
 * changed or saved. While a save runs the controls are `aria-disabled` and the fields read-only:
 * a disabled control would drop the focus.
 */
export function PackagingUnitsEditor({
  productId,
  canWrite,
  atGlobal = true,
  renderName,
  onChanged,
}: {
  productId: string;
  /** Feature 163 (review D15) — without `catalog:write` every control is read-only. */
  canWrite: boolean;
  /** Units and quantities are Global only: outside Global the structural controls are read-only. */
  atGlobal?: boolean;
  /** The unit's name at the editor scope; without it the Global name is shown read-only. */
  renderName?: (unit: PackagingUnitDto) => ReactNode;
  /** Called after an immediate change, so the host refreshes the packaging family of its view. */
  onChanged?: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('catalog');
  const { ask, dialog: removalDialog } = useConfirmRemoval();
  const base = `/api/v1/admin/catalog/products/${productId}/packaging-units`;

  const [units, setUnits] = useState<PackagingUnitDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState('');
  const [newMin, setNewMin] = useState('');
  /** What is typed in a cell and not saved, by {@link cellKey}. A cell without one shows the saved value. */
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  /** Why a cell's value was refused, by {@link cellKey}; `'new'` is the minimum of the unit being added. */
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const saving = useRef(false);
  const errorId = `${useId()}-error`;
  const structural = canWrite && atGlobal;
  const minimumMessage = (): string =>
    t('packagingUnits.error.invalidMinimum', { max: String(ORDER_MINIMUM_MAX) });

  const refuse = (key: string, message: string): void => setRefused((all) => ({ ...all, [key]: message }));
  const accept = (key: string): void => setRefused((all) => without(all, [key]));

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<{ data: PackagingUnitDto[] }>(base);
      setUnits(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('packagingUnits.error.load'));
    }
  }, [base, t]);

  // The first read of a product's units; a read after a save leaves the table on screen.
  useEffect(() => {
    setLoading(true);
    setError(null);
    setDrafts({});
    setRefused({});
    void load().finally(() => setLoading(false));
  }, [load]);

  /** Runs one write at a time. A failure with no `onRefused` of its own is the section's error. */
  const run = async (fn: () => Promise<void>, onRefused: (message: string) => void = setError): Promise<void> => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
      await onChanged?.();
    } catch (err) {
      onRefused(err instanceof ApiError ? err.envelope.error.message : t('productEditor.scopeDialog.error'));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const add = (): void => {
    if (saving.current) return;
    const name = newName.trim();
    const qty = Number(newQty);
    if (name === '' || !Number.isInteger(qty) || qty < 1) {
      setError(t('packagingUnits.error.invalid'));
      return;
    }
    const minimum = parseOrderMinimumInput(newMin);
    if (!minimum.ok) {
      refuse('new', minimumMessage());
      return;
    }
    void run(async () => {
      // Sent only when entered, so a unit without a minimum is created as before.
      await apiClient.post(base, {
        name,
        baseQuantity: qty,
        ...(minimum.value != null ? { minOrderUnits: minimum.value } : {}),
      });
      setNewName('');
      setNewQty('');
      setNewMin('');
    });
  };

  /** Saves what is typed in one cell, when it differs from what is saved. */
  const saveCell = (unit: PackagingUnitDto, field: CellField): void => {
    const key = cellKey(unit.id, field);
    const draft = drafts[key];
    if (draft === undefined || saving.current) return;
    const parsed = parseOrderMinimumInput(draft);
    const pieces = Number(draft);
    const value = field === 'minOrderUnits' ? (parsed.ok ? parsed.value : undefined) : Number.isInteger(pieces) && pieces >= 1 ? pieces : undefined;
    if (value === undefined) {
      refuse(key, field === 'minOrderUnits' ? minimumMessage() : t('packagingUnits.error.invalidQuantity'));
      return;
    }
    if (value === (unit[field] ?? null)) {
      accept(key);
      setDrafts((all) => without(all, [key]));
      return;
    }
    void run(
      async () => {
        await apiClient.patch(`${base}/${unit.id}`, { [field]: value });
        accept(key);
        // What was saved, until the units are read again just below.
        setUnits((all) => all.map((u) => (u.id === unit.id ? { ...u, [field]: value } : u)));
        setDrafts((all) => without(all, [key]));
      },
      (message) => refuse(key, message),
    );
  };

  const messages = [...new Set(Object.values(refused))];
  const refusedA11y = (key: string): { 'aria-invalid'?: true; 'aria-describedby'?: string } => {
    const message = refused[key];
    return message === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': `${errorId}-${messages.indexOf(message)}` };
  };
  const cellProps = (unit: PackagingUnitDto, field: CellField) => {
    const key = cellKey(unit.id, field);
    return {
      value: drafts[key] ?? String(unit[field] ?? ''),
      disabled: !structural,
      readOnly: busy,
      ...refusedA11y(key),
      onChange: (e: ChangeEvent<HTMLInputElement>): void => {
        const typed = e.target.value;
        setDrafts((all) => ({ ...all, [key]: typed }));
        accept(key);
      },
      onBlur: (): void => saveCell(unit, field),
    };
  };
  const inert = busy || undefined;

  // Issue #1489 (CAT-07): removing a unit deletes it at once, so it asks first, in the same
  // dialog as every other structural removal of the editor.
  const remove = async (unit: PackagingUnitDto): Promise<void> => {
    if (saving.current || !(await ask(t('packagingUnits.removeConfirm', { name: unit.name })))) return;
    const id = unit.id;
    void run(async () => {
      await apiClient.delete(`${base}/${id}`);
      const keys = [cellKey(id, 'baseQuantity'), cellKey(id, 'minOrderUnits')];
      setDrafts((all) => without(all, keys));
      setRefused((all) => without(all, keys));
    });
  };

  const move = (index: number, delta: number): void => {
    const next = [...units];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    void run(async () => {
      await apiClient.patch(`${base}/reorder`, { orderedIds: next.map((u) => u.id) });
    });
  };

  return (
    // Issue #1488 (UX audit CAT-06): a section of the Inventory tab's card, not a card inside it;
    // its title is now a heading, where the card head was a plain line of text.
    <EditorSection
      title={sectionTitle(t('packagingUnits.title'), structural, atGlobal ? undefined : t('packagingUnits.setGlobalOnly'))}
    >
      {/* Issue #1492 (CAT-17): kit inputs, table and buttons. The legacy input class these
          used was never defined, so they drew unstyled beside the kit's "Add". */}
      <p className="text-xs text-muted-foreground">{t('packagingUnits.help')}</p>
      {!canWrite ? <p className="text-xs text-muted-foreground">{t('packagingUnits.readOnly')}</p> : null}
      {messages.map((message, i) => (
        <Alert key={message} id={`${errorId}-${i}`} variant="destructive">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ))}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('packagingUnits.loading')}
        </p>
      ) : units.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('packagingUnits.empty')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('packagingUnits.col.name')}</TableHead>
              <TableHead>{t('packagingUnits.col.baseQuantity')}</TableHead>
              <TableHead>{t('packagingUnits.col.minOrderUnits')}</TableHead>
              <TableHead>{t('packagingUnits.col.default')}</TableHead>
              <TableHead>{t('packagingUnits.col.order')}</TableHead>
              <TableHead className="w-[1%]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {units.map((u, i) => (
              <TableRow key={u.id}>
                <TableCell className="min-w-56">
                  {renderName ? (
                    renderName(u)
                  ) : (
                    <Input value={u.name} readOnly aria-label={t('packagingUnits.col.name')} />
                  )}
                </TableCell>
                <TableCell>
                  <Input
                    className="w-28"
                    type="number"
                    min={1}
                    step={1}
                    aria-label={t('packagingUnits.col.baseQuantity')}
                    {...cellProps(u, 'baseQuantity')}
                  />
                </TableCell>
                <TableCell>
                  <Input
                    className="w-28"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={ORDER_MINIMUM_MAX}
                    step={1}
                    aria-label={t('packagingUnits.col.minOrderUnits')}
                    {...cellProps(u, 'minOrderUnits')}
                  />
                </TableCell>
                <TableCell>
                  <input
                    type="radio"
                    className="size-4 accent-primary"
                    name={`pkg-default-${productId}`}
                    checked={u.isDefault}
                    disabled={!structural}
                    aria-disabled={inert}
                    aria-label={t('packagingUnits.col.default')}
                    onChange={() => {
                      if (!u.isDefault) void run(async () => void (await apiClient.patch(`${base}/${u.id}`, { isDefault: true })));
                    }}
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="max-lg:size-11"
                    disabled={!structural}
                    // Not `disabled` at the end of the list: a unit moved there keeps the focus on its button.
                    aria-disabled={busy || i === 0 || undefined}
                    aria-label={t('packagingUnits.action.moveUp')}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="max-lg:size-11"
                    disabled={!structural}
                    // Not `disabled` at the end of the list: a unit moved there keeps the focus on its button.
                    aria-disabled={busy || i === units.length - 1 || undefined}
                    aria-label={t('packagingUnits.action.moveDown')}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {structural ? (
                    <RowRemoveButton
                      label={t('packagingUnits.action.removeFor', { name: u.name })}
                      inert={busy}
                      onClick={() => void remove(u)}
                    />
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {structural ? (
        <div className="flex flex-wrap items-end gap-2">
          <Input
            className="w-auto min-w-48 flex-1"
            placeholder={t('packagingUnits.newName')}
            value={newName}
            readOnly={busy}
            aria-label={t('packagingUnits.col.name')}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Input
            className="w-28"
            type="number"
            min={1}
            step={1}
            placeholder={t('packagingUnits.newQuantity')}
            value={newQty}
            readOnly={busy}
            aria-label={t('packagingUnits.col.baseQuantity')}
            onChange={(e) => setNewQty(e.target.value)}
          />
          <Input
            className="w-40"
            type="number"
            inputMode="numeric"
            min={1}
            max={ORDER_MINIMUM_MAX}
            step={1}
            placeholder={t('packagingUnits.newMinimum')}
            value={newMin}
            readOnly={busy}
            aria-label={t('packagingUnits.col.minOrderUnits')}
            {...refusedA11y('new')}
            onChange={(e) => {
              setNewMin(e.target.value);
              accept('new');
            }}
          />
          {/* Issue #1489 (CAT-07): "Add" adds a row; the page's one Save stays the only filled action. */}
          <Button type="button" variant="outline" size="sm" className="max-lg:min-h-11" aria-disabled={inert} onClick={add}>
            <Plus aria-hidden="true" />
            {t('packagingUnits.action.add')}
          </Button>
        </div>
      ) : null}
      {removalDialog}
    </EditorSection>
  );
}
