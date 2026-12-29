import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState, type ReactNode } from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PushAudienceCriterionNode, PushAudienceRule } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/** Organizations and customers beyond the first 200 in a push message's audience (issue #3754). */

const read = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), file), 'utf8')) as Record<string, string>;
const pwa = read('../packages/modules/pwa/i18n/en.json');
const core = read('../packages/modules/_i18n/i18n/en.json');

const get = vi.fn<(url: string) => Promise<unknown>>();
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: { get: (url: string) => get(url), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

const { PushAudienceRuleBuilder } = await import(
  '../../../../packages/modules/pwa/src/admin/components/PushAudienceRuleBuilder'
);

/** 250 records in name order; the first page holds 200. */
const record = (i: number) => {
  const name = `Name ${String(i).padStart(3, '0')}`;
  return { id: `id-${i}`, name, email: name, taxId: null };
};
const ALL = Array.from({ length: 250 }, (_, i) => record(i));

let latest: PushAudienceCriterionNode;
function mount(type: 'organization' | 'customer', values: string[]): void {
  latest = { kind: 'criterion', type, values };
  function Host(): ReactNode {
    const [value, setValue] = useState<PushAudienceRule>(latest);
    return (
      <PushAudienceRuleBuilder
        value={value}
        onChange={(next): void => {
          latest = next as PushAudienceCriterionNode;
          setValue(next);
        }}
      />
    );
  }
  renderWithI18n(<Host />, { pwa, core });
}

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url) => {
    const query = new URLSearchParams(url.split('?')[1] ?? '');
    const ids = query.get('ids')?.split(',');
    const search = query.get('search');
    const items = ids ? ALL.filter((r) => ids.includes(r.id)) : ALL.filter((r) => r.name.includes(search ?? '')).slice(0, 200);
    return { data: { items } };
  });
});

describe.each(['organization', 'customer'] as const)('push audience: %s', (type) => {
  it('names a chosen record that the first page does not hold, and shows it first', async () => {
    mount(type, ['id-240']);
    await userEvent.click(await screen.findByRole('button', { name: 'Name 240' }));
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes[0]).toBe(screen.getByRole('checkbox', { name: 'Name 240' }));
    expect(boxes[0]).toBeChecked();
  });

  it('picks a record found by a search, and keeps the others', async () => {
    mount(type, ['id-240', 'gone']);
    await userEvent.click(await screen.findByRole('button', { name: `Name 240, ${pwa['audience.unlisted']}` }));
    await userEvent.type(screen.getByRole('searchbox'), '249');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Name 249' }));
    await userEvent.click(screen.getByRole('button', { name: pwa['audience.apply']!.replace('{count}', '3') }));
    expect(latest.values).toEqual(['id-240', 'gone', 'id-249']);
    expect(await screen.findByRole('button', { name: `Name 240, ${pwa['audience.unlisted']}, Name 249` })).toBeInTheDocument();
  });

  it('returns the focus to the values when the panel closes', async () => {
    mount(type, []);
    const values = await screen.findByRole('button', { name: pwa['audience.pickValues']! });
    const cancel = (): Promise<void> => userEvent.click(screen.getByRole('button', { name: core['common.action.cancel']! }));
    const apply = (): Promise<void> =>
      userEvent.click(screen.getByRole('button', { name: pwa['audience.apply']!.replace('{count}', '0') }));
    for (const close of [cancel, apply, () => userEvent.keyboard('{Escape}')]) {
      await userEvent.click(values);
      expect(screen.getByRole('searchbox')).toHaveFocus();
      await close();
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(values).toHaveFocus();
    }
    expect(latest.values).toEqual([]);
  });

  it('says that a search failed', async () => {
    mount(type, []);
    await userEvent.click(await screen.findByRole('button', { name: pwa['audience.pickValues']! }));
    await screen.findByRole('checkbox', { name: 'Name 001' });
    get.mockRejectedValueOnce(new Error('down'));
    await userEvent.type(screen.getByRole('searchbox'), '249');
    expect(await screen.findByRole('alert')).toHaveTextContent(core['common.multiSelect.searchFailed']!);
    expect(screen.queryByText(pwa['audience.noOptions']!)).toBeNull();
  });
});
