import Fastify from 'fastify';
import { DriverException } from '@mikro-orm/core';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { registerErrorEnvelope } from './error-envelope.js';

const POOL_USED_UP = 'timeout exceeded when trying to connect';

async function answerTo(error: Error) {
  const levels: number[] = [];
  const app = Fastify({
    logger: { level: 'warn', stream: { write: (line: string) => void levels.push((JSON.parse(line) as { level: number }).level) } },
  });
  registerErrorEnvelope(app);
  app.get('/read', async () => {
    throw error;
  });
  return { res: await app.inject({ method: 'GET', url: '/read' }), levels };
}

describe('the error envelope answers a wait for a database connection that ran out as 503', () => {
  it.each([
    ['a used-up pool', new Error(POOL_USED_UP)],
    ['a database that does not answer', new Error('Connection terminated due to connection timeout')],
    ['the ORM’s wrapper', new DriverException(new Error(POOL_USED_UP))],
    ['a cause', new Error('flush failed', { cause: new Error(POOL_USED_UP) })],
  ])('%s', async (_name, error) => {
    const { res, levels } = await answerTo(error);
    expect(res.statusCode, res.body).toBe(503);
    expect(res.headers['retry-after']).toBe('10');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.DATABASE_BUSY, message: expect.stringContaining('Try again in a moment') } });
    expect(levels, 'logged once, as a server fault').toEqual([50]);
  });

  it('leaves any other error a 500', async () => {
    expect((await answerTo(new Error('connect ECONNREFUSED'))).res.statusCode).toBe(500);
  });
});
