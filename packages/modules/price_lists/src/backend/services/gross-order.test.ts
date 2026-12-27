import { describe, expect, it } from 'vitest';
import { compareDecimals } from '@endora-commerce/contracts';
import { exactGross, netPositionOf, typeRates } from './gross-order.js';

describe('an order by gross, one rate at a time (issue #3438)', () => {
  it('reads every product type, one without a rate at none', () => {
    const rates = Object.fromEntries(typeRates({ simple: 0.23, virtual: 0.05 }).map((r) => [r.type, r.rate]));
    expect(rates).toEqual({ simple: '0.23', configurable: '0', grouped: '0', bundle: '0', virtual: '0.05' });
  });

  it('is not rounded', () => {
    expect(exactGross('0.0125', '0.23')).toBe('0.015375');
    expect(exactGross('100.0000', '0')).toBe('100.0000');
  });

  it('places a gross position among the net prices of any rate', () => {
    expect(netPositionOf('123.000000', '0.23')).toEqual({ net: '100.0000', exact: true });
    expect(netPositionOf('0.00001', '0.23')).toEqual({ net: '0.0000', exact: false });
    let seed = 3438;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    const rates = ['0', '0.05', '0.08', '0.23', '0.255'];
    for (let i = 0; i < 20_000; i += 1) {
      // Close together, so that many positions meet a net price exactly.
      const position = exactGross((next(300) / 100).toFixed(4), rates[next(5)]!);
      const rate = rates[next(5)]!;
      const at = netPositionOf(position, rate);
      const net = ((Math.round(Number(at.net) * 10_000) + next(5) - 2) / 10_000).toFixed(4);
      if (net.startsWith('-')) continue;
      const byNet = compareDecimals(net, at.net) || (at.exact ? 0 : -1);
      expect(byNet, `${net} at ${rate} against ${position}`).toBe(compareDecimals(exactGross(net, rate), position));
    }
  });
});
