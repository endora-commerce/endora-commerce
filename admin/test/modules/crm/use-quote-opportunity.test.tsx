import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { OpportunityDetail } from '@endora-commerce/contracts';

/**
 * `specs/209-quote-led-crm/` — the quote page's sales panel follows the quote with a few late reads,
 * while an operator may be saving a tag or a field in the same panel. A read asked before the save
 * answers the record as it was; it must not take the saved one back.
 */

const getOpportunity = vi.fn();

vi.mock('../../../../packages/modules/crm/src/admin/api', () => ({
  crmApi: { getOpportunity: (...args: unknown[]) => getOpportunity(...args) },
}));
vi.mock('../../../../packages/modules/crm/src/admin/zones/quote-pairing', () => ({
  useQuotePairingScope: () => undefined,
  forgetQuotePairings: () => undefined,
  readQuotePairing: () => Promise.resolve({ state: 'created', opportunityId: 'opp-1' }),
  pairedOpportunityId: () => 'opp-1',
}));

const { useQuoteOpportunity } = await import('../../../../packages/modules/crm/src/admin/zones/use-quote-opportunity');

const record = (stage: string, tags: string[]): OpportunityDetail =>
  ({ id: 'opp-1', version: 3, status: { code: stage }, value: '0.00', assignee: null, tags }) as unknown as OpportunityDetail;

it('keeps what the operator saved over a read asked before the save', async () => {
  getOpportunity.mockResolvedValueOnce(record('new', []));
  const { result, rerender } = renderHook(({ version }) => useQuoteOpportunity('quote-1', version), {
    initialProps: { version: 1 },
  });
  await waitFor(() => expect(result.current.state.phase).toBe('ready'));

  let answer!: (value: OpportunityDetail) => void;
  getOpportunity.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  rerender({ version: 2 });
  await waitFor(() => expect(getOpportunity).toHaveBeenCalledTimes(2));

  const saved = record('shared', ['Key account']);
  act(() => result.current.accept(saved));
  await act(async () => answer(record('new', [])));
  expect(result.current.state).toMatchObject({ phase: 'ready', opportunity: saved });
});
