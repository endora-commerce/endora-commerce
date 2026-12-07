/**
 * `acceptance:instance` boots the created instance several times in one run
 * (A4, then A8's, A19's and A21's trees). Each boot must be answered by the
 * process it started, and must be gone before the next one asks.
 *
 * The boot used to pick a port at random from 3400–3699 and stop it with a
 * `SIGTERM` to the `pnpm run start` leader alone, without waiting. The server
 * under `pnpm` could outlive that, and a later boot drawing the same port was
 * then answered by the earlier tree: health 200, and the later tree's own
 * module route 404.
 *
 * Every process below is real. The "instance" is a directory whose `start`
 * script runs a server under `pnpm`, which is the shape the runner boots.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { freeLoopbackPort, startInstanceProcess } from '../../../scripts/acceptance/instance-boot.js';
import { stopProcessGroup } from '../../../scripts/acceptance/process-teardown.js';

/** A server that answers with its own tag and ignores the polite signal pnpm forwards. */
const SERVER = `
  const http = require('node:http');
  process.on('SIGTERM', () => {});
  http.createServer((_req, res) => res.end(process.env.TAG)).listen(Number(process.env.PORT), '127.0.0.1', () => {
    console.log('listening');
  });
`;

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeInstance(): string {
  const dir = mkdtempSync(join(tmpdir(), 'acceptance-instance-boot-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'server.cjs'), SERVER);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'fake-instance', private: true, scripts: { start: 'node server.cjs' } }),
  );
  return dir;
}

async function answer(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${String(port)}/`);
    return await response.text();
  } catch {
    return null;
  }
}

async function until<T>(probe: () => Promise<T | null>, ms: number): Promise<T | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null) return value;
    await new Promise((later) => setTimeout(later, 100));
  }
  return null;
}

describe('acceptance:instance boots', () => {
  it('draws a port nothing is listening on', async () => {
    const taken = createServer();
    servers.push(taken);
    await new Promise<void>((listening) => taken.listen(0, '127.0.0.1', listening));
    const takenPort = (taken.address() as { port: number }).port;

    const port = await freeLoopbackPort();
    expect(port).not.toBe(takenPort);
    const probe = createServer();
    servers.push(probe);
    await new Promise<void>((listening, failed) => {
      probe.once('error', failed);
      probe.listen(port, '127.0.0.1', listening);
    });
  });

  it('is answered by the process it started, and leaves nothing listening once stopped', async () => {
    const target = fakeInstance();
    const first = await startInstanceProcess(target, { TAG: 'first' });
    expect(await until(() => answer(first.port), 20_000)).toBe('first');

    expect(await stopProcessGroup(first.child, { graceMs: 2_000 })).not.toBe('survived');
    expect(await answer(first.port)).toBeNull();

    const second = await startInstanceProcess(target, { TAG: 'second' });
    try {
      expect(await until(() => answer(second.port), 20_000)).toBe('second');
    } finally {
      await stopProcessGroup(second.child, { graceMs: 2_000 });
    }
  }, 60_000);
});
