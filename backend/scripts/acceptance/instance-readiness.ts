/**
 * When one boot of the created instance counts as answered (issue #2343).
 *
 * The wait used to take the first answer `/api/v1/_health` gave on the boot's port as the boot
 * being up. That is a weaker condition than the one every assertion after it relies on — that
 * the process answering is **the one this boot started**, composed over the tree as it is now. A
 * server an earlier boot left on the same port satisfies the weak one: it answered A21 once with
 * health 200, and then 404 for the route of a module its own, older tree never had.
 *
 * The condition is asked of the answer itself. The health body carries `uptimeSeconds`, the
 * answering process' age, rounded to the second; a process this boot started cannot be older
 * than the time since it spawned it. An answer from an older process is somebody else's — the
 * server was not restarted — and is never taken for this boot, however long the wait. An answer
 * that carries no age cannot be attributed, and is not taken either: the wait does not guess.
 */

/** What `/api/v1/_health` answered: its status and its parsed body. */
export interface HealthAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** An answer that came from a process older than this boot. */
export interface ForeignAnswer {
  /** The answering process' age, as its health body reported it. */
  readonly uptimeSeconds: number;
  /** How long before the answer this boot spawned its own process. */
  readonly bootAgeSeconds: number;
}

/**
 * Half a second of slack: the platform reports `Math.round(process.uptime())`, so a process
 * exactly as old as the boot can read up to half a second older than it.
 */
const ROUNDING_SLACK_SECONDS = 0.5;

/** Whose process gave `answer`, for a boot spawned at `spawnedAt` and answered at `answeredAt` (ms). */
export function answeredBy(
  answer: HealthAnswer,
  spawnedAt: number,
  answeredAt: number,
): 'this-boot' | 'unidentified' | ForeignAnswer {
  const uptime = (answer.body as { uptimeSeconds?: unknown } | null | undefined)?.uptimeSeconds;
  if (typeof uptime !== 'number' || !Number.isFinite(uptime)) return 'unidentified';
  const bootAgeSeconds = (answeredAt - spawnedAt) / 1000;
  if (uptime <= bootAgeSeconds + ROUNDING_SLACK_SECONDS) return 'this-boot';
  return { uptimeSeconds: uptime, bootAgeSeconds: Math.round(bootAgeSeconds * 10) / 10 };
}

export type Readiness =
  /** The process this boot started answered. */
  | { readonly kind: 'ready'; readonly health: HealthAnswer }
  /** The process this boot started exited first; `foreign` is an older process seen on the port. */
  | { readonly kind: 'exited'; readonly code: number; readonly foreign: ForeignAnswer | null }
  /**
   * The wait ran out. `foreign` is the last older process that answered, `unidentified` that
   * something answered with no age to attribute it by; neither means nothing answered.
   */
  | {
      readonly kind: 'timeout';
      readonly waitedMs: number;
      readonly foreign: ForeignAnswer | null;
      readonly unidentified: boolean;
    };

export interface ReadinessProbe {
  /** Ask `/api/v1/_health` on the boot's port; `null` when nothing answered. */
  readonly health: () => Promise<HealthAnswer | null>;
  /** The started process' exit code, `null` while it runs. */
  readonly exitCode: () => number | null;
  /** When this boot spawned its process, on {@link ReadinessProbe.now}'s clock. */
  readonly spawnedAt: number;
  /** The bound: past it the wait reports what it saw rather than asking again. */
  readonly timeoutMs: number;
  /** How long between two asks. */
  readonly intervalMs: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Wait until the process this boot started answers, it exits, or `timeoutMs` passes. */
export async function waitForThisBoot(probe: ReadinessProbe): Promise<Readiness> {
  const now = probe.now ?? Date.now;
  const sleep = probe.sleep ?? ((ms: number) => new Promise<void>((later) => setTimeout(later, ms)));
  const deadline = probe.spawnedAt + probe.timeoutMs;
  let foreign: ForeignAnswer | null = null;
  let unidentified = false;
  for (;;) {
    const code = probe.exitCode();
    if (code !== null) return { kind: 'exited', code, foreign };
    if (now() > deadline) {
      return { kind: 'timeout', waitedMs: now() - probe.spawnedAt, foreign, unidentified };
    }
    const answer = await probe.health();
    if (answer !== null) {
      const by = answeredBy(answer, probe.spawnedAt, now());
      if (by === 'this-boot') return { kind: 'ready', health: answer };
      if (by === 'unidentified') unidentified = true;
      else foreign = by;
    }
    await sleep(probe.intervalMs);
  }
}

/** Why a boot that is not `ready` was not, in one sentence that names the condition. */
export function describeUnready(outcome: Readiness, port: number): string {
  const older = (answer: ForeignAnswer): string =>
    `server not restarted: port ${String(port)} was answered by a process up ${String(answer.uptimeSeconds)} s, ` +
    `older than this boot (${String(answer.bootAgeSeconds)} s) — a server an earlier boot left behind, not the ` +
    `one this boot started`;
  switch (outcome.kind) {
    case 'ready':
      return `the process this boot started answered on port ${String(port)}`;
    case 'exited':
      return outcome.foreign === null
        ? `the process this boot started exited ${String(outcome.code)} before it answered on port ${String(port)}`
        : `${older(outcome.foreign)}; the process this boot started exited ${String(outcome.code)}`;
    case 'timeout':
      if (outcome.foreign !== null) return `${older(outcome.foreign)}, for all ${String(outcome.waitedMs)} ms of the wait`;
      if (outcome.unidentified) {
        return (
          `port ${String(port)} answered for ${String(outcome.waitedMs)} ms with a health body carrying no ` +
          '`uptimeSeconds`, so no answer could be attributed to the process this boot started'
        );
      }
      return `nothing answered on port ${String(port)} within ${String(outcome.waitedMs)} ms of the boot`;
  }
}
