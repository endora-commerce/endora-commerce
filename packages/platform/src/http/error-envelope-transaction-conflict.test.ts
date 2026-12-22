import Fastify from 'fastify';
import { DeadlockException } from '@mikro-orm/core';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError, registerErrorEnvelope } from './error-envelope.js';

/**
 * Issue #2225 — a Postgres deadlock (`40P01`) or serialization failure
 * (`40001`) is a retryable 409, not an unclassified 500. The client can tell
 * "try again" from "this is broken". The Command Bus does not retry.
 */

interface CapturedLine {
  readonly level: number;
  readonly code?: unknown;
}

function buildProbe(thrower: () => never): {
  app: ReturnType<typeof Fastify>;
  lines: CapturedLine[];
} {
  const lines: CapturedLine[] = [];
  const app = Fastify({
    logger: {
      level: 'warn',
      stream: {
        write(chunk: string) {
          lines.push(JSON.parse(chunk) as CapturedLine);
        },
      },
    },
  });
  registerErrorEnvelope(app);
  app.post('/write', async () => {
    thrower();
  });
  return { app, lines };
}

/**
 * MikroORM's own `DeadlockException`, wrapping a driver error that carries no
 * SQLSTATE — so only the class can be what recognises it.
 */
function deadlockException(message: string): DeadlockException {
  return new DeadlockException(new Error(message));
}

function withSqlState(code: string, message: string, wrap = false): Error {
  const database = Object.assign(new Error(message), { code });
  if (!wrap) return database;
  return new Error(`flush failed: ${message}`, { cause: database });
}

describe('the error envelope answers a Postgres transaction conflict as 409', () => {
  it.each([
    ['DeadlockException (40P01)', () => {
      throw deadlockException('deadlock detected');
    }],
    ['SQLSTATE 40P01 on the error', () => {
      throw withSqlState('40P01', 'deadlock detected');
    }],
    ['SQLSTATE 40001 on the error', () => {
      throw withSqlState('40001', 'could not serialize access due to concurrent update');
    }],
    ['SQLSTATE 40001 nested in cause', () => {
      throw withSqlState('40001', 'could not serialize access due to concurrent update', true);
    }],
    ['DeadlockException nested in cause', () => {
      throw new Error('flush failed', { cause: deadlockException('deadlock detected') });
    }],
    ['SQLSTATE 40P01 nested in previous', () => {
      throw Object.assign(new Error('flush failed'), {
        previous: withSqlState('40P01', 'deadlock detected'),
      });
    }],
    ['SQLSTATE 40001 behind previous then cause', () => {
      throw Object.assign(new Error('flush failed'), {
        previous: withSqlState('40001', 'could not serialize access due to concurrent update', true),
      });
    }],
  ])('maps %s to TRANSACTION_CONFLICT', async (_label, thrower) => {
    const { app, lines } = buildProbe(thrower);
    const response = await app.inject({ method: 'POST', url: '/write' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: ERROR_CODES.TRANSACTION_CONFLICT,
        message: 'A concurrent write blocked this change. Try again.',
        requestId: expect.any(String),
      },
    });
    expect(
      lines.filter((line) => line.level >= 50),
      'a retryable conflict is the client\'s cue to retry, not a server fault',
    ).toHaveLength(0);
    const warnings = lines.filter((line) => line.level === 40);
    expect(warnings, 'a lost race is visible to the operator, once').toHaveLength(1);
    expect(warnings[0]?.code).toBe(ERROR_CODES.TRANSACTION_CONFLICT);
  });

  it('answers 500 for a cause/previous cycle without a conflict, and terminates', async () => {
    const { app, lines } = buildProbe(() => {
      const outer = new Error('flush failed');
      const inner = Object.assign(new Error('wrapped'), { previous: outer });
      Object.assign(outer, { cause: inner });
      throw outer;
    });
    const response = await app.inject({ method: 'POST', url: '/write' });

    expect(response.statusCode).toBe(500);
    expect(lines.filter((line) => line.level === 40)).toHaveLength(0);
  });

  it('does not look past the depth cap', async () => {
    const { app } = buildProbe(() => {
      let current: Error = withSqlState('40P01', 'deadlock detected');
      for (let i = 0; i < 10; i += 1) current = new Error(`wrap ${i}`, { cause: current });
      throw current;
    });
    const response = await app.inject({ method: 'POST', url: '/write' });

    expect(response.statusCode).toBe(500);
  });

  it('leaves a module\'s own contention answer to the module', async () => {
    const { app, lines } = buildProbe(() => {
      const refusal = new HttpError(
        409,
        ERROR_CODES.ORGANIZATION_WRITE_CONTENDED,
        'Another change to organizations was in progress.',
      );
      throw Object.assign(refusal, { cause: withSqlState('40P01', 'deadlock detected') });
    });
    const response = await app.inject({ method: 'POST', url: '/write' });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: ERROR_CODES.ORGANIZATION_WRITE_CONTENDED } });
    expect(lines.filter((line) => line.level === 40)).toHaveLength(0);
  });

  it('still answers 500 for an unrelated database code', async () => {
    const { app, lines } = buildProbe(() => {
      throw withSqlState('55P03', 'lock_not_available');
    });
    const response = await app.inject({ method: 'POST', url: '/write' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({
      error: { code: ERROR_CODES.INTERNAL },
    });
    expect(lines.filter((line) => line.level >= 50).length).toBeGreaterThan(0);
  });
});
