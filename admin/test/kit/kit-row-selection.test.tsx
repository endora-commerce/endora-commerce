import { afterEach, describe, expect, it, vi } from 'vitest';
import { act as flush, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, type ReactElement } from 'react';
import {
  ResponsiveTable,
  SelectionBar,
  selectionColumn,
  useRowSelection,
  type ResponsiveColumn,
  type RowSelection,
} from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';
import { setMobileViewport } from '../setup';

/**
 * Feature 228, slice 1 (FR-001, FR-035, R-18): the kit's row selection —
 * `useRowSelection`, `selectionColumn` and `SelectionBar` — as a list uses
 * them. A selection holds rows of the page on screen only, so a bulk action
 * never names a row the operator no longer sees.
 */

interface Row {
  id: string;
  name: string;
}

const en = shippedCoreBundle('en');
const oak = { id: 'a', name: 'Oak chair' };
const pine = { id: 'b', name: 'Pine desk' };
const elm = { id: 'c', name: 'Elm shelf' };
const nameColumn: ResponsiveColumn<Row> = { id: 'name', header: 'Name', render: (row) => row.name };

function List(props: {
  rows: Row[];
  resetKey?: string;
  max?: number;
  onRowClick?: (row: Row) => void;
  onAct?: (ids: readonly string[]) => void;
  /** The ids that may be ticked; every row when unset. */
  selectable?: string[];
  mode?: 'auto' | 'table-scroll';
  /** Hands the test each render's selection, to keep one from an earlier page. */
  onSelection?: (selection: RowSelection) => void;
  withFocusTarget?: boolean;
}): ReactElement {
  const { rows, resetKey = '', max, onRowClick, onAct, selectable, mode, onSelection, withFocusTarget } = props;
  const rowIds = selectable ?? rows.map((row) => row.id);
  const selection = useRowSelection({ rowIds, resetKey, max });
  onSelection?.(selection);
  const focusTarget = useRef<HTMLButtonElement>(null);
  return (
    <>
      {withFocusTarget ? (
        <button type="button" ref={focusTarget}>
          Search
        </button>
      ) : null}
      <SelectionBar selection={selection} {...(withFocusTarget ? { focusAfterClear: focusTarget } : {})}>
        <button type="button" onClick={(): void => onAct?.(selection.selectedIds)}>
          Act
        </button>
      </SelectionBar>
      <ResponsiveTable
        data={rows}
        keyExtractor={(row) => row.id}
        columns={[selectionColumn<Row>({ selection, rowId: (row) => row.id, rowLabel: (row) => row.name }), nameColumn]}
        isRowSelected={(row) => selection.isSelected(row.id)}
        {...(onRowClick ? { onRowClick } : {})}
        {...(mode ? { mode } : {})}
      />
    </>
  );
}

const rowBox = (name: string): HTMLInputElement => screen.getByRole('checkbox', { name: new RegExp(name) });
const allBox = (): HTMLInputElement =>
  screen.getAllByRole('checkbox').find((box) => box.closest('thead') !== null) as HTMLInputElement;
const act = (): HTMLElement => screen.getByRole('button', { name: 'Act' });
const barRegion = (): HTMLElement => document.querySelector('[data-selection-bar]') as HTMLElement;

afterEach(() => setMobileViewport(false));

describe('row selection', () => {
  it('hands the action the ticked rows in page order and marks them selected', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine, elm]} onAct={onAct} />, en);

    await user.click(rowBox('Elm shelf'));
    await user.click(rowBox('Oak chair'));
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['a', 'c']);
    expect(screen.getByText('Oak chair').closest('tr')).toHaveAttribute('data-state', 'selected');
    expect(screen.getByText('Pine desk').closest('tr')).not.toHaveAttribute('data-state');
  });

  it('unticking a row takes it out of the selection', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine]} onAct={onAct} />, en);

    await user.click(rowBox('Oak chair'));
    await user.click(rowBox('Pine desk'));
    await user.click(rowBox('Oak chair'));
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['b']);
  });

  it('ticks every row of the page from the header, and unticks them all from it again', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine, elm]} onAct={onAct} />, en);

    await user.click(allBox());
    await user.click(act());
    expect(onAct).toHaveBeenLastCalledWith(['a', 'b', 'c']);
    expect(allBox()).toBeChecked();

    await user.click(allBox());
    expect(allBox()).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Act' })).toBeNull();
  });

  it('shows the header box as mixed while only some rows are ticked', async () => {
    const user = userEvent.setup();
    renderWithI18n(<List rows={[oak, pine]} />, en);
    expect(allBox()).not.toBePartiallyChecked();

    await user.click(rowBox('Pine desk'));

    expect(allBox()).toBePartiallyChecked();
    expect(allBox()).not.toBeChecked();
  });

  it('names each row checkbox after its row', () => {
    renderWithI18n(<List rows={[oak, pine]} />, en);
    expect(screen.getByText('Oak chair').closest('tr')).toContainElement(rowBox('Oak chair'));
    expect(screen.getByText('Pine desk').closest('tr')).toContainElement(rowBox('Pine desk'));
  });

  it('clears the selection when the filter, sort or page changes, and does not bring it back', async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithI18n(<List rows={[oak, pine]} resetKey="page=1" />, en);
    await user.click(rowBox('Oak chair'));

    rerender(<List rows={[oak, pine]} resetKey="page=2" />);

    expect(rowBox('Oak chair')).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Act' })).toBeNull();

    rerender(<List rows={[oak, pine]} resetKey="page=1" />);
    expect(rowBox('Oak chair')).not.toBeChecked();
  });

  it('ignores a clear or a tick kept from an earlier page', async () => {
    const user = userEvent.setup();
    let kept: RowSelection | null = null;
    const keep = (selection: RowSelection): void => {
      kept ??= selection;
    };
    const onAct = vi.fn();
    const { rerender } = renderWithI18n(<List rows={[oak, pine]} resetKey="page=1" onSelection={keep} />, en);
    const fromPage1 = kept as unknown as RowSelection;

    rerender(<List rows={[oak, pine]} resetKey="page=2" onAct={onAct} />);
    await user.click(rowBox('Pine desk'));
    flush(() => fromPage1.clear());
    flush(() => fromPage1.toggle('a'));
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['b']);
  });

  it('drops a row that leaves the page, and does not tick it again when it returns', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    const { rerender } = renderWithI18n(<List rows={[oak, pine]} onAct={onAct} />, en);
    await user.click(rowBox('Oak chair'));
    await user.click(rowBox('Pine desk'));

    rerender(<List rows={[pine]} onAct={onAct} />);
    await user.click(act());
    expect(onAct).toHaveBeenLastCalledWith(['b']);

    rerender(<List rows={[oak, pine]} onAct={onAct} />);
    expect(rowBox('Oak chair')).not.toBeChecked();
  });

  it('refuses a tick over the limit and says why beside the disabled boxes', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine, elm]} max={2} onAct={onAct} />, en);

    await user.click(rowBox('Oak chair'));
    expect(rowBox('Elm shelf')).toBeEnabled();
    await user.click(rowBox('Pine desk'));
    await user.click(rowBox('Elm shelf'));
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['a', 'b']);
    expect(rowBox('Elm shelf')).toBeDisabled();
    expect(rowBox('Oak chair')).toBeEnabled();
    const note = document.getElementById(rowBox('Elm shelf').getAttribute('aria-describedby') ?? '');
    expect(note).not.toBeNull();
    expect(note).toBeVisible();
    expect(note).toHaveTextContent('2');
    const announced = screen.getByRole('status').textContent ?? '';
    expect(note?.textContent).not.toBe('');
    expect(announced).toContain(note?.textContent);
  });

  it('ticks from the header no more rows than the limit, leaving the header mixed', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine, elm]} max={2} onAct={onAct} />, en);

    await user.click(allBox());
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['a', 'b']);
    expect(allBox()).toBePartiallyChecked();

    await user.click(allBox());
    expect(rowBox('Oak chair')).not.toBeChecked();
    expect(rowBox('Pine desk')).not.toBeChecked();
    expect(allBox()).not.toBePartiallyChecked();
  });

  it('ticks from the header in addition to the rows already ticked', async () => {
    const user = userEvent.setup();
    const onAct = vi.fn();
    renderWithI18n(<List rows={[oak, pine, elm]} max={2} onAct={onAct} />, en);

    await user.click(rowBox('Elm shelf'));
    await user.click(allBox());
    await user.click(act());

    expect(onAct).toHaveBeenLastCalledWith(['a', 'c']);
  });

  it('gives no box to a row that may not be ticked, and disables the header box when no row may', () => {
    const { rerender } = renderWithI18n(<List rows={[oak, pine]} selectable={['a']} />, en);
    expect(screen.getByText('Oak chair').closest('tr')).toContainElement(rowBox('Oak chair'));
    expect(within(screen.getByText('Pine desk').closest('tr') as HTMLElement).queryByRole('checkbox')).toBeNull();
    expect(allBox()).toBeEnabled();

    rerender(<List rows={[oak, pine]} selectable={[]} />);
    expect(allBox()).toBeDisabled();
  });

  it('does not open the row when its checkbox is pressed', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    renderWithI18n(<List rows={[oak]} onRowClick={onRowClick} />, en);

    await user.click(rowBox('Oak chair'));
    await user.click(allBox());

    expect(onRowClick).not.toHaveBeenCalled();
    await user.click(screen.getByText('Oak chair'));
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('ticks the box, and does not open the row, on a click in its cell beside the box', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    renderWithI18n(<List rows={[oak, pine]} onRowClick={onRowClick} />, en);

    await user.click(rowBox('Oak chair').closest('td') as HTMLElement);
    expect(rowBox('Oak chair')).toBeChecked();
    expect(onRowClick).not.toHaveBeenCalled();

    await user.click(allBox().closest('th') as HTMLElement);
    expect(rowBox('Pine desk')).toBeChecked();

    await user.click(screen.getByText('Pine desk').closest('td') as HTMLElement);
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('lets a shortcut pressed on a box reach the page', () => {
    const shortcut = vi.fn();
    const listen = (event: KeyboardEvent): void => {
      if (event.key === 'k' && event.ctrlKey) shortcut();
    };
    window.addEventListener('keydown', listen);
    try {
      renderWithI18n(<List rows={[oak]} />, en);
      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
      expect(shortcut).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(rowBox('Oak chair'), { key: 'k', ctrlKey: true });
      fireEvent.keyDown(allBox(), { key: 'k', ctrlKey: true });
      expect(shortcut).toHaveBeenCalledTimes(3);
    } finally {
      window.removeEventListener('keydown', listen);
    }
  });

  it('announces the count politely, from a region present before anything is ticked', async () => {
    const user = userEvent.setup();
    renderWithI18n(<List rows={[oak, pine]} />, en);
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveTextContent('');

    await user.click(rowBox('Oak chair'));
    await user.click(rowBox('Pine desk'));

    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('2');
  });

  it('clears from the bar and puts focus on the header box, not on the page', async () => {
    const user = userEvent.setup();
    renderWithI18n(<List rows={[oak, pine]} />, en);
    await user.click(rowBox('Oak chair'));
    const region = act().closest('[data-selection-bar]') as HTMLElement;

    await user.click(within(region).getByRole('button', { name: /clear/i }));

    expect(rowBox('Oak chair')).not.toBeChecked();
    expect(allBox()).toHaveFocus();
  });

  it('on clear puts focus where the list asks for it', async () => {
    const user = userEvent.setup();
    renderWithI18n(<List rows={[oak, pine]} withFocusTarget />, en);
    await user.click(rowBox('Oak chair'));

    await user.click(within(barRegion()).getByRole('button', { name: /clear/i }));

    expect(rowBox('Oak chair')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus();
  });

  describe('on a phone', () => {
    it('puts the checkbox on the card, keeps the first column as its headline, and does not open the card', async () => {
      setMobileViewport(true);
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      renderWithI18n(<List rows={[oak, pine]} onRowClick={onRowClick} />, en);

      const box = rowBox('Oak chair');
      const card = box.closest('.b2b-responsive-card') as HTMLElement;
      expect(card.querySelector('.b2b-responsive-card__headline')).toHaveTextContent('Oak chair');

      await user.click(box);
      fireEvent.keyDown(box, { key: ' ' });
      fireEvent.keyDown(box, { key: 'Enter' });

      expect(box).toBeChecked();
      expect(card).toHaveAttribute('data-state', 'selected');
      expect(onRowClick).not.toHaveBeenCalled();
    });

    it('offers ticking the whole page before any card is ticked, and keeps focus in the bar region on clear', async () => {
      setMobileViewport(true);
      const user = userEvent.setup();
      const onAct = vi.fn();
      renderWithI18n(<List rows={[oak, pine]} onAct={onAct} />, en);

      await user.click(within(barRegion()).getByRole('checkbox'));
      await user.click(act());
      expect(onAct).toHaveBeenLastCalledWith(['a', 'b']);

      await user.click(within(barRegion()).getByRole('button', { name: /clear/i }));
      expect(rowBox('Oak chair')).not.toBeChecked();
      expect(document.activeElement).not.toBe(document.body);
      expect(barRegion().contains(document.activeElement)).toBe(true);
    });

    it('keeps focus on the page box when it unticks the whole page', async () => {
      setMobileViewport(true);
      const user = userEvent.setup();
      renderWithI18n(<List rows={[oak, pine]} />, en);
      await user.click(rowBox('Oak chair'));
      await user.click(within(barRegion()).getByRole('checkbox'));
      expect(rowBox('Pine desk')).toBeChecked();

      await user.click(within(barRegion()).getByRole('checkbox'));

      expect(rowBox('Oak chair')).not.toBeChecked();
      expect(document.activeElement).not.toBe(document.body);
      expect(within(barRegion()).getByRole('checkbox')).toHaveFocus();
    });

    it.each([
      ['cards', 'auto'],
      ['a scrolling table', 'table-scroll'],
    ] as const)('offers one box for the whole page with %s', async (_, mode) => {
      setMobileViewport(true);
      const user = userEvent.setup();
      renderWithI18n(<List rows={[oak, pine]} mode={mode} />, en);
      await user.click(rowBox('Oak chair'));
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    });
  });
});
