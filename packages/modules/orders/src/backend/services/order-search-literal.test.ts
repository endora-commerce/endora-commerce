import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { OrderListService } from './order-list-service.js';
import { OrderReadService } from './order-read-port.js';

/**
 * An entity manager that answers every read with nothing and keeps every string the reads
 * were given — filter values and statement parameters alike. `answers` names a read's answer.
 */
function recordingEm(answers: Readonly<Record<string, unknown>> = {}): { em: EntityManager; strings: string[] } {
  const strings: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(collect);
  };
  const em: EntityManager = new Proxy({} as EntityManager, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'getConnection') return () => em;
      if (prop === 'getTransactionContext') return () => undefined;
      const answer = typeof prop === 'string' && prop in answers ? answers[prop] : prop === 'findAndCount' ? [[], 0] : prop === 'count' ? 0 : prop === 'findOne' ? null : [];
      if (prop === 'execute') {
        return async (...args: unknown[]) => {
          collect(args);
          return answer;
        };
      }
      return async (_entity: unknown, ...rest: unknown[]) => {
        collect(rest);
        return answer;
      };
    },
  });
  return { em, strings };
}

/** The search text every case below types: a percent sign and an underscore. */
const TYPED = 'ab%_yz';
/** What a LIKE pattern holds when the text is matched as itself. */
const LITERAL = 'ab\\%\\_yz';

function expectLiteral(strings: readonly string[]): void {
  const patterns = strings.filter((s) => s.includes('yz'));
  expect(patterns.length).toBeGreaterThan(0);
  for (const pattern of patterns.filter((s) => s !== TYPED)) expect(pattern).toContain(LITERAL);
}

describe('orders — the order-number fragment is matched as typed', () => {
  it('matches % and _ literally', async () => {
    const { em, strings } = recordingEm();
    const port = new OrderReadService(() => em, {} as never, {} as never);
    await port.findIdsByBusinessIdLike(TYPED, 10);
    expectLiteral(strings);
  });

  it('matches % and _ literally in a whole order number, and nothing around it', async () => {
    const { em, strings } = recordingEm();
    await new OrderReadService(() => em, {} as never, {} as never).findIdsByBusinessId(` ${TYPED} `);
    expect(strings).toContain(LITERAL);
    expect(strings).not.toContain(`%${LITERAL}%`);
  });

  it('matches % and _ literally in the order list', async () => {
    const { em, strings } = recordingEm();
    const names = { searchIdsByName: async () => [] } as never;
    const service = new OrderListService(() => em, {} as never, names, names);
    // What the list reads after its filter does not matter here; the filter is recorded first.
    await service.list({ page: 1, pageSize: 10, q: TYPED }).catch(() => undefined);
    expectLiteral(strings);
  });
});
