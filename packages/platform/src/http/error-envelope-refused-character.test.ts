import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { registerErrorEnvelope } from './error-envelope.js';

/**
 * PostgreSQL stores no NUL character: a text parameter with one is refused with `22021`, a JSON one
 * with `22P05`, a statement with one in its own text with `08P01`. A request that carries the character is told so with a 400. The same database error
 * for a request that does not carry it is this server's own fault and stays a logged 500.
 */

interface CapturedLine {
  readonly level: number;
  readonly msg?: string;
}

const NUL = '\u0000';

function buildProbe(thrown: Error): { app: ReturnType<typeof Fastify>; lines: CapturedLine[] } {
  const lines: CapturedLine[] = [];
  const app = Fastify({
    logger: { level: 'warn', stream: { write: (chunk: string) => void lines.push(JSON.parse(chunk) as CapturedLine) } },
  });
  registerErrorEnvelope(app);
  app.all('/items/:key', async () => {
    throw thrown;
  });
  return { app, lines };
}

const refusal = (code: string): Error => Object.assign(new Error('refused by the database'), { code });
const wrapped = (code: string): Error => new Error('flush failed', { cause: refusal(code) });

const CARRYING = [
  ['the path', { method: 'GET', url: '/items/a%00b' }],
  ['the query', { method: 'GET', url: '/items/a?q=%00' }],
  ['a repeated query value', { method: 'GET', url: '/items/a?q=b&q=%00' }],
  ['the body, nested', { method: 'POST', url: '/items/a', payload: { lines: [{ note: `x${NUL}` }] } }],
  ['a key of the body', { method: 'POST', url: '/items/a', payload: { [`x${NUL}`]: 1 } }],
] as const;

describe('a character the database refuses', () => {
  it.each(CARRYING)('in %s answers 400 and one warning', async (_label, request) => {
    for (const error of [refusal('22021'), refusal('22P05'), refusal('08P01'), wrapped('22021')]) {
      const { app, lines } = buildProbe(error);
      const response = await app.inject(request);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: ERROR_CODES.VALIDATION_FAILED, requestId: expect.any(String) },
      });
      expect(lines.map((line) => line.level)).toEqual([40]);
    }
  });

  it.each([
    ['nothing of the kind', { method: 'POST', url: '/items/a?q=b', payload: { note: 'x', count: 1, none: null } }],
    ['only its written-out escape', { method: 'POST', url: '/items/a', payload: { note: '\\u0000 %00' } }],
  ] as const)('stays a logged 500 when the request carries %s', async (_label, request) => {
    for (const code of ['22021', '22P05', '08P01']) {
      const { app, lines } = buildProbe(refusal(code));
      const response = await app.inject(request);
      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: ERROR_CODES.INTERNAL } });
      expect(lines.map((line) => line.level)).toEqual([50]);
    }
  });

  it('does not excuse another error of a request that carries it', async () => {
    for (const error of [new Error('a defect'), refusal('22P02'), refusal('42P01')]) {
      const { app, lines } = buildProbe(error);
      const response = await app.inject({ method: 'GET', url: '/items/%00' });
      expect(response.statusCode).toBe(500);
      expect(lines.map((line) => line.level)).toEqual([50]);
    }
  });
});
