import { useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiClient, ApiError } from '@endora-commerce/admin-kit/lib';
import { RecordFilters } from '../../../../packages/modules/tasks/src/admin/components/RecordFilters';
import { renderTasks, en } from './tasks-fixtures';

/**
 * Issue #502 — the Tasks list narrowed to one record from the filter bar: the
 * record a Task belongs to, a linked record, the parent Task; each named from
 * the address too, and *unavailable* when the reader may not see it.
 */
const API = '/api/v1/admin/tasks';
const PROJECT = '00000000-0000-4000-8000-0000000000c1';
const ORDER = '00000000-0000-4000-8000-0000000000c2';
const PARENT = '00000000-0000-4000-8000-0000000000c3';
const getSpy = vi.spyOn(apiClient, 'get');
const asked = (): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(API));

let address = new URLSearchParams();
function Bar(props: { start: string }): ReactNode {
  const [params, setParams] = useState(() => new URLSearchParams(props.start));
  address = params;
  return <RecordFilters idPrefix="t" params={params} onChange={setParams} />;
}
const show = (start = '', permissions = ['tasks:read', 'orders:read'], present = ['tasks', 'orders', 'crm']) =>
  renderTasks(<Bar start={start} />, { path: '/tasks', pattern: '/tasks', permissions, present });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name, { selector: 'input' });
const notFound = () =>
  Promise.reject(new ApiError(404, { error: { code: 'TASK_NOT_FOUND', message: 'none', requestId: 'r' } } as never));

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    const query = new URLSearchParams(path.split('?')[1] ?? '');
    if (path.startsWith(`${API}/lookups/context-filters`)) {
      const hit = { contextType: 'project', id: PROJECT, label: 'PRJ-1 Fit-out', groups: [] };
      return Promise.resolve({ data: query.has('contextId') && query.get('contextId') !== PROJECT ? [] : [hit] });
    }
    if (path.startsWith(`${API}/lookups/records`)) return Promise.resolve({ data: [{ id: ORDER, label: 'ORD-7' }] });
    if (path === `${API}/${PARENT}`) return Promise.resolve({ data: { id: PARENT, number: 'TSK-9', title: 'Fit the shop' } });
    if (path.startsWith(`${API}?`)) {
      return Promise.resolve({
        items: [{ id: PARENT, number: 'TSK-9', title: 'Fit the shop', status: { name: 'To do' } }],
        nextCursor: null,
      });
    }
    if (path.startsWith(`${API}/`)) return notFound();
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

describe('RecordFilters', () => {
  it('filters by the record tasks belong to, its type and id together, and is cleared together', async () => {
    show('q=x');
    await userEvent.click(field(en('list.col.context')));
    await userEvent.click(await screen.findByRole('option', { name: /PRJ-1/ }));
    expect(address.toString()).toBe(`q=x&contextType=project&contextId=${PROJECT}`);
    expect(field(en('list.col.context')).value).toBe('PRJ-1 Fit-out');
    // Picked, so already named: not asked for again by id.
    expect(asked().some((path) => path.includes('contextId='))).toBe(false);
    await userEvent.click(within(field(en('list.col.context')).parentElement!).getByRole('button', { name: /clear/i }));
    expect(address.toString()).toBe('q=x');
  });

  it('filters by a linked record of a kind chosen first; another kind drops the record', async () => {
    show('', ['tasks:read', 'orders:read', 'crm:read']);
    const kind = screen.getByLabelText(en('filter.linked'));
    await userEvent.selectOptions(kind, 'order');
    expect(address.toString()).toBe('');
    await userEvent.click(field(en('filter.linked.record')));
    await userEvent.click(await screen.findByRole('option', { name: /ORD-7/ }));
    expect(address.toString()).toBe(`linkedKind=order&linkedId=${ORDER}`);
    await userEvent.selectOptions(kind, 'opportunity');
    expect(address.toString()).toBe('');
    expect(kind).toHaveValue('opportunity');
  });

  it('offers only the kinds the reader may read and whose module is on, and no control without one', () => {
    const { unmount } = show('', ['tasks:read', 'orders:read', 'crm:read'], ['tasks', 'orders']);
    const kinds = within(screen.getByLabelText(en('filter.linked'))).getAllByRole('option');
    expect(kinds.map((option) => option.getAttribute('value'))).toEqual(['', 'order']);
    unmount();
    show('', ['tasks:read']);
    expect(screen.queryByLabelText(en('filter.linked'))).toBeNull();
  });

  it('issue #3238 — offers quote requests to a reader holding rfqs:read alone, and looks them up for filtering', async () => {
    show('', ['tasks:read', 'rfqs:read'], ['tasks', 'quote_requests']);
    const kind = screen.getByLabelText(en('filter.linked'));
    expect(within(kind).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['', 'quote_request']);
    await userEvent.selectOptions(kind, 'quote_request');
    await userEvent.click(field(en('filter.linked.record')));
    await userEvent.click(await screen.findByRole('option', { name: /ORD-7/ }));
    expect(address.toString()).toBe(`linkedKind=quote_request&linkedId=${ORDER}`);
    const records = asked().filter((path) => path.startsWith(`${API}/lookups/records`));
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((path) => new URLSearchParams(path.split('?')[1]).get('purpose') === 'filter')).toBe(true);
  });

  it('issue #3238 — names a quote request of an address through the filter lookup', async () => {
    show(`linkedKind=quote_request&linkedId=${ORDER}`, ['tasks:read', 'rfqs:read'], ['tasks', 'quote_requests']);
    await waitFor(() => expect(field(en('filter.linked.record')).value).toBe('ORD-7'));
    const byId = asked().filter((path) => path.startsWith(`${API}/lookups/records`) && path.includes('id='));
    expect(byId).toEqual([`${API}/lookups/records?kind=quote_request&id=${ORDER}&purpose=filter`]);
  });

  it('offers as a parent only tasks that have sub-tasks', async () => {
    show();
    await userEvent.type(field(en('filter.parent')), 'fit');
    await userEvent.click(await screen.findByRole('option', { name: /TSK-9 Fit the shop/ }));
    expect(address.toString()).toBe(`parentId=${PARENT}`);
    expect(asked().every((path) => path.includes('hasSubtasks=true'))).toBe(true);
  });

  it('names the records of an address, in upper case too', async () => {
    show(`contextType=project&contextId=${PROJECT.toUpperCase()}&linkedKind=order&linkedId=${ORDER}&parentId=${PARENT}`);
    await waitFor(() => expect(field(en('list.col.context')).value).toBe('PRJ-1 Fit-out'));
    await waitFor(() => expect(field(en('filter.linked.record')).value).toBe('ORD-7'));
    await waitFor(() => expect(field(en('filter.parent')).value).toBe('TSK-9 Fit the shop'));
  });

  it('calls a record the reader may not see unavailable, and still lets it be cleared', async () => {
    const hidden = '00000000-0000-4000-8000-0000000000c9';
    show(`contextType=project&contextId=${hidden}&parentId=${hidden}&linkedKind=opportunity&linkedId=anna`);
    for (const name of ['list.col.context', 'filter.parent', 'filter.linked.record']) {
      await waitFor(() => expect(field(en(name)).value).toBe(en('context.unavailable')));
    }
    // A kind the reader may not read, named by the address, is still there to be cleared.
    await userEvent.selectOptions(screen.getByLabelText(en('filter.linked')), '');
    await userEvent.click(within(field(en('filter.parent')).parentElement!).getByRole('button', { name: /clear/i }));
    expect(address.toString()).toBe(`contextType=project&contextId=${hidden}`);
  });

  it('says that the records could not be loaded', async () => {
    getSpy.mockImplementation(() => Promise.reject(new Error('down')));
    show();
    await userEvent.click(field(en('list.col.context')));
    expect(await within(await screen.findByRole('listbox')).findByText(en('filter.recordError'))).toBeInTheDocument();
  });
});
