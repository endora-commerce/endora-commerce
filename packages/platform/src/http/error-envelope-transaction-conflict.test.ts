import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { registerErrorEnvelope } from './error-envelope.js';

/**
 * Issue #2225 — a Postgres deadlock (`40P01`) or serialization failure
 * (`40001`) is a retryable 409, not an unclassified 500. The client can tell
 * "try again" from "this is broken". The Command Bus does not retry.
 */

interface CapturedLine {
  readonly level: number;
}

function buildProbe(thrower: () => never): {
  app: ReturnType<typeof Fastify>;
  lines: CapturedLine[];
} {
  const lines: CapturedLine[] = [];
  const app = Fastify({
    logger: {
      level: 'error',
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

/** MikroORM's `DeadlockException` shape — recognised by constructor name. */
class DeadlockException extends Error {
  readonly code = '40P01';
  constructor(message: string) {
    super(message);
    this.name = 'DeadlockException';
  }
}

function withSqlState(code: string, message: string, wrap = false): Error {
  const database = Object.assign(new Error(message), { code });
  if (!wrap) return database;
  return new Error(`flush failed: ${message}`, { cause: database });
}

describe('the error envelope answers a Postgres transaction conflict as 409', () => {
  it.each([
    ['DeadlockException (40P01)', () => {
      throw new DeadlockException('deadlock detected');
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
      throw new Error('flush failed', { cause: new DeadlockException('deadlock detected') });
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
