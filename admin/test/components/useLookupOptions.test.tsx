import { StrictMode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { useLookupOptions, type LookupOptions, type LookupRequest } from '@endora-commerce/admin-kit/components';

/** The options of a picker whose list is longer than one page (issue #3754). */
interface Row {
  value: string;
}

const PAGE: Row[] = [{ value: 'a' }, { value: 'b' }];
const load = vi.fn<(request: LookupRequest) => Promise<Row[]>>();
let lookup: LookupOptions<Row>;
let choose: (next: string[]) => void;

function mount(chosen: string[], enabled = true): void {
  function Host(): null {
    const [value, setValue] = useState(chosen);
    choose = setValue;
    lookup = useLookupOptions({ load, chosen: value, enabled });
    return null;
  }
  render(
    <StrictMode>
      <Host />
    </StrictMode>,
  );
}

const values = (): string[] => lookup.options.map((option) => option.value);
const requests = (): LookupRequest[] => load.mock.calls.map(([request]) => request);

beforeEach(() => {
  load.mockReset();
  load.mockImplementation(async ({ search, ids }) =>
    ids ? ids.filter((id) => id !== 'gone').map((value) => ({ value })) : search ? [{ value: `found-${search}` }] : PAGE,
  );
});

describe('useLookupOptions', () => {
  it('asks once for the first page, and by id only for the chosen values it does not hold', async () => {
    mount(['a', 'far', 'gone']);
    await waitFor(() => expect(lookup.unresolved.size).toBe(0));
    expect(requests()).toEqual([{}, { ids: ['far', 'gone'] }]);
    expect(values()).toEqual(['a', 'b', 'far']);
  });

  it('asks for a value chosen later, and for none twice', async () => {
    mount([]);
    await waitFor(() => expect(lookup.loaded).toBe(true));
    act(() => choose(['late']));
    await waitFor(() => expect(values()).toContain('late'));
    act(() => choose(['late', 'a']));
    expect(requests()).toEqual([{}, { ids: ['late'] }]);
  });

  it('names at most a hundred ids in one request', async () => {
    mount(Array.from({ length: 150 }, (_, i) => `id-${i}`));
    await waitFor(() => expect(lookup.unresolved.size).toBe(0));
    expect(requests().map((request) => request.ids?.length)).toEqual([undefined, 100, 50]);
  });

  it('adds what a search finds and keeps the rest', async () => {
    mount([]);
    await waitFor(() => expect(lookup.loaded).toBe(true));
    act(() => lookup.search('x'));
    expect(lookup.searchState).toBe('searching');
    act(() => lookup.search(' xy '));
    await waitFor(() => expect(lookup.searchState).toBe('idle'));
    expect(requests()).toEqual([{}, { search: 'xy' }]);
    expect(values()).toEqual(['a', 'b', 'found-xy']);
  });

  it('says that a search failed, and keeps the options', async () => {
    mount([]);
    await waitFor(() => expect(lookup.loaded).toBe(true));
    load.mockRejectedValueOnce(new Error('down'));
    act(() => lookup.search('x'));
    await waitFor(() => expect(lookup.searchState).toBe('failed'));
    expect(values()).toEqual(['a', 'b']);
    act(() => lookup.search(''));
    expect(lookup.searchState).toBe('idle');
  });

  it('does not call a value absent when the request for its name failed', async () => {
    load.mockImplementation(async ({ ids }) => (ids ? Promise.reject(new Error('down')) : PAGE));
    mount(['far']);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect([...lookup.unresolved]).toEqual(['far']);
  });

  it('asks for nothing until it is enabled', () => {
    mount(['a'], false);
    expect(load).not.toHaveBeenCalled();
  });
});
