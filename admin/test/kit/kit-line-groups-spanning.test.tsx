import { StrictMode, useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  LineGroupsEditor,
  type GroupedReorderLabels,
  type LineGroupsEditorGroup,
  type LineGroupsEditorLabels,
} from '@endora-commerce/admin-kit/components';
import { expectNoAxeViolations } from '../helpers/axe';

/**
 * `specs/208-quote-line-editing/` FR-022, contracts/admin-ui.md §3 — a spanning line in the
 * kit's `LineGroupsEditor` (`isSpanning`). A quote's separator is a line of the editor like any
 * other: it drags, keyboard-moves and *Move to group*s like a product line and is announced with
 * the caller's label. In table layout the editor gives it one row of one cell across every
 * column, unpadded, and `renderLine` returns that cell's content.
 */

interface Line {
  key: string;
  groupKey: string | null;
  kind: 'product' | 'separator';
  name: string;
}

const REORDER: GroupedReorderLabels = {
  itemGrabbed: (c) => `Grabbed ${c.name}`,
  itemMoved: (c) => `${c.name} moved to ${c.section}, ${c.index} of ${c.total}`,
  itemDropped: (c) => `${c.name} dropped`,
  itemCancelled: (c) => `${c.name} back`,
  groupGrabbed: (c) => `Grabbed group ${c.name}`,
  groupMoved: (c) => `Group ${c.name} moved to ${c.index} of ${c.total}`,
  groupDropped: (c) => `Group ${c.name} dropped`,
  groupCancelled: (c) => `Group ${c.name} back`,
  atStart: (c) => `${c.name} is first`,
  atEnd: (c) => `${c.name} is last`,
  itemHandle: (c) => `Drag ${c.name}`,
  groupHandle: (c) => `Drag group ${c.name}`,
};

const LABELS: LineGroupsEditorLabels = {
  addGroup: 'Add group',
  groupName: 'Group name',
  groupNamePlaceholder: 'e.g. Ground floor',
  nameRequired: 'Enter a group name.',
  deleteGroup: (c) => `Delete group ${c.name}`,
  deletedAnnouncement: (c) => `Group ${c.name} deleted.`,
  ungrouped: 'Ungrouped',
  emptyGroup: 'Drag lines here or use Move to group.',
  moveToGroup: (c) => `Move ${c.name} to group`,
  moveGroupUp: (c) => `Move group ${c.name} up`,
  moveGroupDown: (c) => `Move group ${c.name} down`,
  limitReached: (c) => `At most ${c.max} groups.`,
  instructions: 'Press Space to lift a line, the arrow keys to move it, Space to drop it.',
  reorder: REORDER,
};

const GROUPS: LineGroupsEditorGroup[] = [
  { key: 'g1', name: 'Ground floor' },
  { key: 'g2', name: 'Options' },
];
const LINES: Line[] = [
  { key: 's1', groupKey: 'g1', kind: 'separator', name: 'Hall' },
  { key: 'l1', groupKey: 'g1', kind: 'product', name: 'Bolt' },
  { key: 'l2', groupKey: 'g1', kind: 'product', name: 'Nut' },
  { key: 'l3', groupKey: null, kind: 'product', name: 'Washer' },
];

const COLUMNS = 3;
const label = (line: Line): string => (line.kind === 'separator' ? `Separator ${line.name}` : line.name);

interface HarnessProps {
  groups?: LineGroupsEditorGroup[];
  lines?: Line[];
  layout?: 'list' | 'table';
  spanning?: boolean;
  onLines?: (lines: Line[]) => void;
}

function Harness(props: HarnessProps): ReactElement {
  const [groups, setGroups] = useState(props.groups ?? GROUPS);
  const [lines, setLines] = useState(props.lines ?? LINES);
  const table = (props.layout ?? 'table') === 'table';
  return (
    <LineGroupsEditor<Line>
      layout={props.layout ?? 'table'}
      columnCount={COLUMNS}
      tableHeader={
        <tr>
          <th>Product</th>
          <th>Quantity</th>
          <th>Actions</th>
        </tr>
      }
      groups={groups}
      lines={lines}
      onChange={(next) => {
        setGroups(next.groups);
        setLines(next.lines);
        props.onLines?.(next.lines);
      }}
      getLineLabel={label}
      {...(props.spanning === false ? {} : { isSpanning: (line: Line) => line.kind === 'separator' })}
      renderLine={(line, slots) =>
        line.kind === 'separator' ? (
          <div data-testid={`line-${line.key}`} className="flex items-center gap-2 px-2 py-1">
            {slots.handle}
            <strong>{line.name}</strong>
            {slots.moveMenu}
          </div>
        ) : table ? (
          <>
            <td data-testid={`line-${line.key}`}>{line.name}</td>
            <td>1</td>
            <td>
              {slots.handle}
              {slots.moveMenu}
            </td>
          </>
        ) : (
          <div data-testid={`line-${line.key}`}>
            {slots.handle}
            {line.name}
            {slots.moveMenu}
          </div>
        )
      }
      labels={LABELS}
    />
  );
}

const order = (): string[] =>
  screen.getAllByTestId(/^line-/).map((element) => element.getAttribute('data-testid')!.slice(5));

describe('LineGroupsEditor — spanning lines (spec 208, FR-022)', () => {
  it('renders a spanning line as one row of one unpadded cell across every column', async () => {
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    const row = screen.getByTestId('line-s1').closest('tr')!;
    const cells = within(row).getAllByRole('cell');
    expect(cells).toHaveLength(1);
    expect(cells[0]!.getAttribute('colspan')).toBe(String(COLUMNS));
    expect(cells[0]).toHaveClass('p-0');
    expect(row).toHaveAttribute('data-spanning');
    // A product line keeps the caller's cells, unwrapped.
    const product = screen.getByTestId('line-l1').closest('tr')!;
    expect(within(product).getAllByRole('cell')).toHaveLength(COLUMNS);
    expect(product).not.toHaveAttribute('data-spanning');
    await expectNoAxeViolations(document.body);
  });

  it('is one row in the bare table too, with no group', () => {
    render(<Harness groups={[]} lines={LINES.map((line) => ({ ...line, groupKey: null }))} />);
    const row = screen.getByTestId('line-s1').closest('tr')!;
    expect(within(row).getAllByRole('cell')).toHaveLength(1);
    expect(within(row).getByRole('cell').getAttribute('colspan')).toBe(String(COLUMNS));
  });

  it('drags like a line: the row carries the same drag props', () => {
    render(<Harness />);
    const separatorRow = screen.getByTestId('line-s1').closest('tr')!;
    const productRow = screen.getByTestId('line-l1').closest('tr')!;
    expect(separatorRow.getAttribute('draggable')).toBe('true');
    expect(separatorRow.getAttribute('aria-roledescription')).toBe(productRow.getAttribute('aria-roledescription'));

    // A native drag of the separator onto the Washer row moves it there.
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string): void => void data.set(type, value),
      getData: (type: string): string => data.get(type) ?? '',
      dropEffect: 'move',
      effectAllowed: 'move',
    };
    const target = screen.getByTestId('line-l3').closest('tr')!;
    fireEvent.dragStart(separatorRow, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragEnd(separatorRow, { dataTransfer });
    expect(within(screen.getByRole('rowgroup', { name: 'Ungrouped' })).getByTestId('line-s1')).toBeTruthy();
  });

  it('keyboard-moves like a line and is announced with the caller’s label', async () => {
    const user = userEvent.setup();
    let latest: Line[] = LINES;
    render(<Harness onLines={(lines) => (latest = lines)} />);

    const handle = screen.getByRole('button', { name: 'Drag Separator Hall' });
    handle.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(screen.getByText('Grabbed Separator Hall')).toBeTruthy());
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByText('Separator Hall moved to Ground floor, 2 of 3')).toBeTruthy());
    await user.keyboard(' ');
    await waitFor(() => expect(screen.getByText('Separator Hall dropped')).toBeTruthy());
    expect(order().slice(0, 3)).toEqual(['l1', 's1', 'l2']);
    expect(latest.find((line) => line.key === 's1')?.groupKey).toBe('g1');
  });

  it('moves to another group through Move to group', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Move Separator Hall to group' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Options' }));
    const options = screen.getByRole('rowgroup', { name: 'Options' });
    expect(within(options).getByTestId('line-s1')).toBeTruthy();
    expect(within(within(options).getByTestId('line-s1').closest('tr')!).getAllByRole('cell')).toHaveLength(1);
  });

  it('in list layout the caller’s block is kept as it is, marked spanning', () => {
    render(<Harness layout="list" />);
    const block = screen.getByTestId('line-s1');
    expect(block.closest('td')).toBeNull();
    expect(block.parentElement).toHaveAttribute('data-spanning');
  });

  it('without isSpanning every line is the caller’s cells, as before', () => {
    render(<Harness spanning={false} />);
    const row = screen.getByTestId('line-s1').closest('tr')!;
    expect(row).not.toHaveAttribute('data-spanning');
    // The caller returned a block, not cells: the editor did not wrap it.
    expect(screen.getByTestId('line-s1').closest('td')).toBeNull();
  });
});
