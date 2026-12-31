import { describe, expect, it } from 'vitest';
import { ReturnStatusGraph, buildDefaultReturnGraph, DEFAULT_RETURN_STATUSES } from './return-status-graph.js';
import { settlementReachesResolved, settlesWithoutReceipt, type SettlementSourceFacts } from './settlement-source.js';

/** Issue #3824 — a consumer's withdrawal no goods are expected for is settled from *Authorized*. */
describe('the status a settlement starts from', () => {
  const noGoods: SettlementSourceFacts = {
    id: '00000000-0000-4000-8000-000000003824',
    statusCode: 'authorized',
    kind: 'return',
    consumerWithdrawal: true,
    goodsNotExpected: true,
    goodsReceivedAt: null,
    returnProofAt: null,
  };
  const graph = buildDefaultReturnGraph();

  it('takes a no-goods withdrawal to resolved from authorized, which the shipped graph has no edge for', () => {
    expect(graph.canTransition('authorized', 'resolved')).toBe(false);
    expect(settlesWithoutReceipt(noGoods, graph)).toBe(true);
    expect(settlementReachesResolved(noGoods, graph)).toBe(true);
  });

  it.each<[string, Partial<SettlementSourceFacts>]>([
    ['goods are coming back', { goodsNotExpected: false }],
    ['goods were received', { goodsReceivedAt: new Date() }],
    ['their sending is proven', { returnProofAt: new Date() }],
    ['an ordinary return', { consumerWithdrawal: false }],
    ['a return not classified', { consumerWithdrawal: null }],
    ['a complaint', { kind: 'complaint' }],
    ['a case not authorized yet', { statusCode: 'new' }],
  ])('keeps today’s way for %s', (_what, over) => {
    const facts = { ...noGoods, ...over };
    expect(settlesWithoutReceipt(facts, graph)).toBe(false);
    expect(settlementReachesResolved(facts, graph)).toBe(graph.canTransition(facts.statusCode, 'resolved'));
  });

  it.each<[string, Partial<SettlementSourceFacts>]>([
    ['goods are coming back', { goodsNotExpected: false }],
    ['goods were received', { goodsReceivedAt: new Date() }],
    ['their sending is proven', { returnProofAt: new Date() }],
  ])('keeps the way of a settlement decided and not finished when %s meanwhile', (_what, over) => {
    const decided = { ...noGoods, ...over, settlementDecision: {}, settlementDecidedAt: new Date() };
    expect(settlesWithoutReceipt(decided, graph)).toBe(true);
    expect(settlesWithoutReceipt({ ...decided, settlementDecision: null, settlementDecidedAt: null }, graph)).toBe(false);
    // Only a consumer's withdrawal on Authorized.
    expect(settlesWithoutReceipt({ ...decided, consumerWithdrawal: false }, graph)).toBe(false);
    expect(settlesWithoutReceipt({ ...decided, kind: 'complaint' }, graph)).toBe(false);
    expect(settlesWithoutReceipt({ ...decided, statusCode: 'new' }, graph)).toBe(false);
  });

  it('still settles a case in received by the edge the graph has', () => {
    expect(settlementReachesResolved({ ...noGoods, statusCode: 'received', goodsNotExpected: false }, graph)).toBe(true);
  });

  it('holds in a graph the shop changed: another way to resolved, and none through received', () => {
    const statuses = [
      ...DEFAULT_RETURN_STATUSES.map((s) => ({ ...s })),
      { code: 'inspected', name: { en: 'Inspected' }, defaultName: 'Inspected', isInitial: false, isTerminal: false, isSystem: false, weight: 35, color: '#000000' },
    ];
    const custom = new ReturnStatusGraph(statuses, [
      { fromStatusCode: 'new', toStatusCode: 'authorized', isSystem: false },
      { fromStatusCode: 'authorized', toStatusCode: 'inspected', isSystem: false },
      { fromStatusCode: 'inspected', toStatusCode: 'resolved', isSystem: false },
    ]);
    expect(settlesWithoutReceipt(noGoods, custom)).toBe(true);
    expect(settlementReachesResolved({ ...noGoods, consumerWithdrawal: false }, custom)).toBe(false);
  });

  it('not when the shop made authorized a closing status, or has no resolved', () => {
    const closing = new ReturnStatusGraph(
      DEFAULT_RETURN_STATUSES.map((s) => (s.code === 'authorized' ? { ...s, isTerminal: true } : { ...s })),
      [],
    );
    expect(settlesWithoutReceipt(noGoods, closing)).toBe(false);
    const withoutResolved = new ReturnStatusGraph(
      DEFAULT_RETURN_STATUSES.filter((s) => s.code !== 'resolved').map((s) => ({ ...s })),
      [],
    );
    expect(settlesWithoutReceipt(noGoods, withoutResolved)).toBe(false);
  });
});
