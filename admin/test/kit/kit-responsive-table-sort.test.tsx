import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ReactElement, ReactNode } from 'react';
import { ResponsiveTable, type ResponsiveColumn, type TableSort } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';
import { adminSession, withSession } from '../helpers/render-with-session';
import { setMobileViewport } from '../setup';

/**
 * Issue #502 — `ResponsiveTable`'s sortable headers: off unless the list passes
 * `onSortChange`, buttons named by the header's own text, `aria-sort` on the one
 * sorted column, and no sorting of its own.
 */

type Row = { id: string; name: string; due: string };
const en = shippedCoreBundle('en');
const session = adminSession({ permissions: ['*'] });
const wrap = (ui: ReactNode): ReactElement => withSession(<>{ui}</>, { session });
const rows: Row[] = [
  { id: 'a', name: 'Pine desk', due: '2' },
  { id: 'b', name: 'Oak chair', due: '1' },
];
const columns: ResponsiveColumn<Row>[] = [
  { id: 'name', header: 'Name', primary: true, sortKey: 'name', render: (row) => row.name },
  { id: 'due', header: 'Due', sortKey: 'dueOn', render: (row) => row.due },
  { id: 'owner', header: 'Owner', render: () => 'Anna' },
  { id: 'menu', header: 'Actions', headerHidden: true, sortKey: 'menu', render: () => null },
];

function renderTable(sorting: { sort?: TableSort | null; onSortChange?: (next: TableSort) => void } = {}) {
  return renderWithI18n(
    wrap(<ResponsiveTable data={rows} columns={columns} keyExtractor={(row) => row.id} label="Tasks" {...sorting} />),
    en,
  );
}
const head = (name: string) => screen.getByRole('columnheader', { name });

afterEach(() => setMobileViewport(false));

describe('ResponsiveTable — sortable headers', () => {
  it('keeps plain headers for a list that does not ask for sorting, whatever its columns name', () => {
    renderTable({ sort: { key: 'name', dir: 'asc' } });
    expect(screen.queryAllByRole('button')).toEqual([]);
    for (const header of screen.getAllByRole('columnheader')) expect(header).not.toHaveAttribute('aria-sort');
  });

  it('makes buttons of the headers with a key, and says which column is sorted and how', () => {
    renderTable({ sort: { key: 'dueOn', dir: 'desc' }, onSortChange: vi.fn() });
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Name', 'Due']);
    expect(head('Due')).toHaveAttribute('aria-sort', 'descending');
    expect(head('Name')).not.toHaveAttribute('aria-sort');
    expect(head('Owner')).not.toHaveAttribute('aria-sort');
  });

  it('asks for ascending first and turns the sorted column round, with the keyboard too, and moves no row itself', async () => {
    const onSortChange = vi.fn();
    renderTable({ sort: { key: 'dueOn', dir: 'asc' }, onSortChange });
    await userEvent.click(within(head('Name')).getByRole('button'));
    expect(onSortChange).toHaveBeenLastCalledWith({ key: 'name', dir: 'asc' });
    within(head('Due')).getByRole('button').focus();
    await userEvent.keyboard('{Enter}');
    expect(onSortChange).toHaveBeenLastCalledWith({ key: 'dueOn', dir: 'desc' });
    expect(screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      'Pine desk',
      'Oak chair',
    ]);
  });

  it('marks no column while the list is in an order no column has', () => {
    renderTable({ sort: { key: 'created', dir: 'desc' }, onSortChange: vi.fn() });
    for (const header of screen.getAllByRole('columnheader')) expect(header).not.toHaveAttribute('aria-sort');
  });

  it('shows no header button on a phone, whose cards have no headers', () => {
    setMobileViewport(true);
    renderTable({ sort: null, onSortChange: vi.fn() });
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('has no axe violation', async () => {
    const { container } = renderTable({ sort: { key: 'name', dir: 'asc' }, onSortChange: vi.fn() });
    const { violations } = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  });
});
