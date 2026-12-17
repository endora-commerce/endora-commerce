import type { FastifyInstance } from 'fastify';
import type { EventBusDrainResult } from '../events/bus.js';

/**
 * A composition's shutdown order (issue #2408).
 *
 * awilix 14 refuses every **uncached** resolution while a container is
 * disposing, and every port gate is a transient registration
 * (`kernel/ports/provide.ts`). A queue worker drained by its container disposer
 * therefore cannot finish a job that resolves a port through the cradle: the
 * job fails, its bookkeeping is lost, and BullMQ retries work that already
 * happened. So workers are drained **before** the container starts disposing,
 * twice over:
 *
 *  1. on `app.close()`, by {@link workerDrainPlugin}'s `preClose` hook — before
 *     any module's `onClose` hook closes a producer queue a job enqueues into;
 *  2. at the start of {@link createCompositionDispose}'s sequence — a no-op when
 *     step 1 ran, and the drain for a composition that never built a server
 *     (a boot failure, a CLI command, a test).
 *
 * A container disposer may still close what it owns, but it must not resolve
 * through the container: by then nothing uncached resolves.
 *
 * The event bus is drained after the workers and before the container (issue
 * #2500). Its dispatch is fire-and-forget, so a handler still running when the
 * container disposes would fail on its first uncached resolution and its work
 * would be lost, with no redelivery. {@link createCompositionDispose} has the
 * bus stop starting dispatches — an event emitted from then on, an in-flight
 * handler's included, is logged and not run — and waits for the running ones,
 * bounded by `EVENT_BUS_DRAIN_TIMEOUT_MS`. It runs in `dispose()` and not in
 * the `preClose` hook: Fastify runs `preClose` while HTTP requests are still in
 * flight, and their events must still be delivered. The workers drain first so
 * that the events their last jobs emit are delivered too.
 */

/** The part of a BullMQ `Worker` the drain needs. */
export interface DrainableWorker {
  /** Stop taking jobs and resolve once the in-flight ones have finished. */
  close(): Promise<void>;
}

/**
 * Close every worker in parallel and wait for all of them, whatever their
 * module's presence. A worker whose close fails does not stop the others, and
 * does not fail the shutdown: what is left of it is the container disposer's
 * backstop.
 */
export async function drainWorkers(workers: readonly DrainableWorker[]): Promise<void> {
  await Promise.allSettled(workers.map((worker) => worker.close()));
}

/**
 * The root plugin that drains `workers()` on `app.close()`. A `preClose` hook,
 * not `onClose`: modules' `onClose` hooks close the producer queues their own
 * jobs enqueue into, so the jobs have to have finished first.
 */
export function workerDrainPlugin(
  workers: () => readonly DrainableWorker[],
): (app: FastifyInstance) => Promise<void> {
  return async (app) => {
    app.addHook('preClose', async () => {
      await drainWorkers(workers());
    });
  };
}

export interface CompositionShutdownSteps {
  /** Read at dispose time: the list is live. */
  readonly workers: () => readonly DrainableWorker[];
  /** The composition's bus, drained after the workers (issue #2500). */
  readonly eventBus: { drain(): Promise<EventBusDrainResult> };
  /** The event-bus subscriptions the modules made through `ctx.subscribe`. */
  readonly unsubscribes: readonly (() => void)[];
  readonly container: { dispose(): Promise<void> };
  /** What the composition closes after its container — Redis, the ORM. */
  readonly afterContainer: () => Promise<void>;
}

/**
 * The composition's `dispose()`: drain the workers, drain the event bus, drop
 * the event-bus subscriptions, dispose the container, then run the tail.
 *
 * Idempotent through one cached promise. awilix 14 rejects a second
 * `container.dispose()` while the first runs, and two shutdown signals in a row
 * (SIGINT, then SIGTERM) call this twice; the second caller now waits for the
 * same shutdown instead of failing it.
 */
export function createCompositionDispose(steps: CompositionShutdownSteps): () => Promise<void> {
  let running: Promise<void> | undefined;
  const run = async (): Promise<void> => {
    await drainWorkers(steps.workers());
    await steps.eventBus.drain();
    for (const unsubscribe of steps.unsubscribes) unsubscribe();
    await steps.container.dispose();
    await steps.afterContainer();
  };
  return () => {
    running ??= run();
    return running;
  };
}
