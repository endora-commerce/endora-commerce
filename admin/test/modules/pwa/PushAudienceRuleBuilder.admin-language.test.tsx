import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PushAudienceRule } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2602 — the push audience value picker names a sales channel, customer
 * group or organization in the admin's language, which is any enabled
 * language, rather than in English or Polish first.
 */
const read = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), file), 'utf8')) as Record<string, string>;
const pwa = read('../packages/modules/pwa/i18n/en.json');
const core = read('../packages/modules/_i18n/i18n/en.json');

const get = vi.fn<(url: string) => Promise<unknown>>();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: { get: (url: string) => get(url), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  };
});

const { PushAudienceRuleBuilder } = await import(
  '../../../../packages/modules/pwa/src/admin/components/PushAudienceRuleBuilder'
);

const RULE: PushAudienceRule = {
  kind: 'group',
  op: 'AND',
  children: [{ kind: 'criterion', type: 'salesChannel', values: [] }],
};

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({
    data: {
      items: [
        { id: 'ch-1', code: 'b2b', name: { 'en-US': 'Wholesale', 'pl-PL': 'Hurt', 'de-DE': 'Großhandel' } },
        { id: 'ch-2', code: 'b2c', name: { 'es-ES': 'Minorista' } },
      ],
    },
  });
});

describe('PushAudienceRuleBuilder — admin language (#2602)', () => {
  it('names the sales channels in German for a German admin', async () => {
    const bundle = { pwa, core };
    render(
      <TranslationProvider language="de" initialBundle={bundle} initialFallbackBundle={bundle}>
        <PushAudienceRuleBuilder value={RULE} onChange={vi.fn()} />
      </TranslationProvider>,
    );

    await userEvent.setup().click(screen.getByRole('button', { name: pwa['audience.pickValues']! }));

    expect(await screen.findByRole('checkbox', { name: /Großhandel/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Wholesale/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Minorista/ })).toBeInTheDocument();
  });
});
