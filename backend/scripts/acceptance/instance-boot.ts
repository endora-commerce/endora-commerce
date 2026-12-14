/**
 * How `acceptance:instance` starts one boot of the created instance.
 *
 * A run boots the instance several times (A4, then the trees A8, A19 and A21
 * leave), and each boot has to be answered by the process it started. Two
 * things make that hold:
 *
 *   * **The port is one nothing listens on**, asked of the kernel rather than
 *     drawn at random from a fixed range, so a boot never shares a port with
 *     a server still there from an earlier one.
 *   * **The boot is a process group of its own** (`detached: true`), tracked
 *     from the moment it starts, so `stopProcessGroup` reaches the server
 *     under `pnpm run start` and not only the `pnpm` leader, and returns only
 *     once the group is empty.
 *
 * Neither is what decides that the boot answered: `instance-readiness.ts` asks
 * that of the answer itself (issue #2343).
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createServer } from 'node:net';
import type { Readable } from 'node:stream';

import { trackProcessGroup } from './process-teardown.js';

/** A loopback port nothing is listening on at the moment of asking. */
export async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address !== null ? resolvePort(address.port) : reject(new Error('no port')),
      );
    });
  });
}

export interface InstanceProcess {
  /** The `pnpm run start` leader of the boot's own process group. Stop it with `stopProcessGroup`. */
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
  readonly port: number;
  /**
   * `Date.now()` just before the spawn: no process this boot started can be older than this,
   * which is what tells its answer from an earlier boot's (`instance-readiness.ts`).
   */
  readonly spawnedAt: number;
}

/** `pnpm run start` in `target`, on a free loopback port, in a tracked process group of its own. */
export async function startInstanceProcess(
  target: string,
  environment: NodeJS.ProcessEnv,
): Promise<InstanceProcess> {
  const port = await freeLoopbackPort();
  const spawnedAt = Date.now();
  const child = trackProcessGroup(
    spawn('pnpm', ['run', 'start'], {
      cwd: target,
      env: { ...process.env, ...environment, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    }),
  );
  return { child, port, spawnedAt };
}
