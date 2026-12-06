// Issue #2329 — `buildServer` must not trip a Fastify deprecation warning.
//
// Fastify 5.12.8 emits FSTDEP023 whenever `disableRequestLogging` is passed at
// all, even as its own default `false`, which put a deprecation line into every
// API, worker and test-harness boot. The assertion covers every `FSTDEP*` code,
// not only 023, so the next deprecated option is caught here as well.
//
// Fastify emits each deprecation through `process-warning`, which calls
// `process.emitWarning(message, name, code)` once per process — spying on it
// while the server is built is what observes the warning.

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildServer } from '../composition/index.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
});

function fastifyDeprecationCodes(calls: readonly unknown[][]): string[] {
  const codes: string[] = [];
  for (const call of calls) {
    const [warning, nameOrOptions, code] = call;
    if (typeof code === 'string' && code.startsWith('FSTDEP')) codes.push(code);
    if (typeof nameOrOptions === 'object' && nameOrOptions !== null) {
      const optionCode = (nameOrOptions as { code?: unknown }).code;
      if (typeof optionCode === 'string' && optionCode.startsWith('FSTDEP')) codes.push(optionCode);
    }
    if (warning instanceof Error) {
      const errorCode = (warning as Error & { code?: unknown }).code;
      if (typeof errorCode === 'string' && errorCode.startsWith('FSTDEP')) codes.push(errorCode);
    }
  }
  return codes;
}

describe('buildServer deprecation warnings', () => {
  it('builds the server without emitting any Fastify FSTDEP warning', async () => {
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);

    app = await buildServer({
      sessionCookieSecret: 'test-secret-do-not-use-in-production',
      openApi: { title: 'deprecation warning test', version: 'test', serverUrl: 'http://localhost' },
      disableRateLimit: true,
    });
    await app.ready();

    expect(fastifyDeprecationCodes(emitWarning.mock.calls)).toEqual([]);
  });
});
