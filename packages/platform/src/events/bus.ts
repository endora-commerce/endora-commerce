/**
 * In-process typed event bus (R-17). Every module emits named events here; other
 * modules and the webhook bridge subscribe. Durable delivery (retries, external URLs)
 * is handled by the webhook-delivery worker — this bus is in-process only.
 *
 * Emissions are buffered inside a per-request scope (if an ambient scope exists) so
 * an aborted transaction does not leak half-domain events. Outside of a scope the
 * dispatch starts at once and is not awaited by the emitter: the first handler is
 * called synchronously, and each later one after the previous one has settled.
 *
 * A scope also holds work deferred through {@link EventBus.afterScope} (issue
 * #1926): it runs once the scope's function has resolved — on the Command path,
 * once the transaction has committed — and before the buffered events dispatch.
 *
 * At shutdown the composition calls {@link EventBus.drain} (issue #2500): the
 * bus stops starting dispatches, waits a bounded time for the ones already
 * running and for the work their handlers left behind ({@link EventBus.waitFor}),
 * and only then is the container disposed.
 */

import { outsideGuard } from '../db/module-write-guard.js';
import { AsyncLocalStorage } from 'async_hooks';
import { refuseWriteInPolicyParticipant } from '../kernel/policies/frame.js';

export interface EventBase {
  eventId: string;
  occurredAt: string;
}

type Handler<P> = (payload: P) => void | Promise<void>;

/** Optional details of one {@link EventBus.on} subscription. */
export interface EventSubscriptionOptions {
  /**
   * Who subscribed — a module id, for a subscription made through
   * `ctx.subscribe`. Named in the shutdown drain's log lines; when absent the
   * handler's function name stands in.
   */
  readonly subscriber?: string;
}

/** A handler a dispatch was running when {@link EventBus.drain} stopped waiting. */
export interface EventHandlerInFlight {
  readonly eventName: string;
  readonly subscriber: string;
}

export interface EventBusDrainOptions {
  /** How long to wait for the running dispatches. Defaults to {@link EVENT_BUS_DRAIN_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

export interface EventBusDrainResult {
  /** True when every running dispatch finished within the bound. */
  readonly drained: boolean;
  /** The handlers still running when the bound was hit; empty when `drained`. */
  readonly stillRunning: readonly EventHandlerInFlight[];
}

/**
 * The default bound of {@link EventBus.drain}: long enough for a handler's
 * database write or enqueue, short enough to fit inside a container
 * orchestrator's default termination grace period (30 s on Kubernetes) with
 * the rest of the shutdown.
 */
export const EVENT_BUS_DRAIN_TIMEOUT_MS = 10_000;

/** One `on` call. `active` turns false when it is unsubscribed (issue #1987). */
interface Registration {
  readonly fn: Handler<unknown>;
  readonly subscriber: string;
  active: boolean;
}

/**
 * One dispatch that has started and not finished, and the handler it is in — or work a handler
 * left behind ({@link EventBus.waitFor}), under the event and the subscriber that left it.
 */
interface InFlightDispatch {
  readonly eventName: string;
  current: string | undefined;
}

/**
 * `open` dispatches; `draining` lets the dispatches already started finish and
 * starts none; `closed` (once a drain has stopped waiting) also skips the
 * handlers an unfinished dispatch had not reached.
 */
type BusState = 'open' | 'draining' | 'closed';

interface Scope {
  pending: Array<{ eventName: string; payload: unknown }>;
  deferred: Array<() => void | Promise<void>>;
}

const scopeStorage = new AsyncLocalStorage<Scope>();

export class EventBus<Events extends Record<string, EventBase> = Record<string, EventBase>> {
  private readonly handlers = new Map<string, Registration[]>();
  private readonly inFlight = new Set<InFlightDispatch>();
  private idleWaiters: Array<() => void> = [];
  private state: BusState = 'open';

  on<K extends keyof Events & string>(
    eventName: K,
    handler: Handler<Events[K]>,
    options: EventSubscriptionOptions = {},
  ): () => void {
    const registration: Registration = {
      fn: handler as Handler<unknown>,
      subscriber: options.subscriber ?? (handler.name || 'anonymous'),
      active: true,
    };
    const list = this.handlers.get(eventName) ?? [];
    list.push(registration);
    this.handlers.set(eventName, list);
    return () => {
      registration.active = false;
      const current = this.handlers.get(eventName);
      if (!current) return;
      const idx = current.indexOf(registration);
      if (idx >= 0) current.splice(idx, 1);
    };
  }

  emit<K extends keyof Events & string>(eventName: K, payload: Events[K]): void {
    // `specs/188-policy-points/` FR-005 — a policy participant decides and never emits.
    refuseWriteInPolicyParticipant('EventBus.emit');
    const scope = scopeStorage.getStore();
    if (scope) {
      scope.pending.push({ eventName, payload });
      return;
    }
    void this.dispatch(eventName, payload);
  }

  /**
   * Defer `fn` until the enclosing {@link run} scope has succeeded (issue #1926,
   * `specs/186-aggregate-ports/` research R-16.1).
   *
   * Inside a scope, `fn` is queued on the innermost one and the returned promise
   * resolves at once. When the scope's function resolves, the queued functions
   * run in the order they were deferred, each awaited, and only then do the
   * scope's buffered events dispatch — so a subscriber never observes what the
   * deferred work exists to replace (D-93: an access-cache drop precedes the
   * event). When the scope's function throws, the queue is discarded with the
   * events. The Command Bus wraps its transaction in a scope, so for a Command —
   * its child Commands included — "the scope succeeded" means "committed".
   *
   * Outside any scope there is nothing to wait for, and `fn` runs and is awaited
   * immediately.
   *
   * Like an event handler, a deferred function is isolated: if it throws, the
   * error is logged the way a failing handler is, the remaining deferred
   * functions still run and the buffered events are still dispatched — the
   * write has already committed, and one failed follow-up must not hide it
   * from the caller or from subscribers. Outside a scope the same holds: the
   * returned promise resolves. A function deferred here should still not fail
   * for a reason the write could answer for — the access-cache drop degrades
   * to `null` rather than throwing.
   */
  afterScope(fn: () => void | Promise<void>): Promise<void> {
    const scope = scopeStorage.getStore();
    if (scope) {
      scope.deferred.push(fn);
      return Promise.resolve();
    }
    return this.runDeferred(fn);
  }

  /** One deferred function, isolated as a handler is (issue #1926). */
  private async runDeferred(fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      console.warn(JSON.stringify({ level: 'warn', msg: 'deferred scope work threw', error: String(err) }));
    }
  }

  /**
   * Run fn inside a scope that buffers emitted events. If fn succeeds, the work
   * deferred through {@link afterScope} runs, then the buffered events are
   * dispatched; a deferred function that throws is logged and skipped. If fn
   * throws, both are dropped.
   */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const scope: Scope = { pending: [], deferred: [] };
    return scopeStorage.run(scope, async () => {
      const result = await fn();
      for (const deferred of scope.deferred) {
        await this.runDeferred(deferred);
      }
      for (const entry of scope.pending) {
        await this.dispatch(entry.eventName, entry.payload);
      }
      return result;
    });
  }

  /**
   * Stop starting dispatches and wait for the ones already running (issue
   * #2500). The composition calls this at shutdown, before it disposes its
   * container: awilix 14 refuses every uncached resolution while a container
   * disposes, so a handler still running then could not reach a port or `em`.
   *
   * From the call on, a dispatch that would start — an `emit` outside a scope,
   * a scope's buffered events, an event a running handler emits — is not run,
   * and is logged. A dispatch already started runs its remaining handlers
   * while the drain waits. The wait is bounded by `timeoutMs`; when the bound
   * is hit the handlers still running are logged and returned, and from then
   * on an unfinished dispatch skips the handlers it has not reached, each
   * logged. A handler already running cannot be stopped.
   *
   * The bus does not reopen. Calling this again waits again for what is still
   * running.
   */
  async drain(options: EventBusDrainOptions = {}): Promise<EventBusDrainResult> {
    if (this.state === 'open') this.state = 'draining';
    const timeoutMs = options.timeoutMs ?? EVENT_BUS_DRAIN_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const idle = new Promise<void>((resolve) => {
      if (this.inFlight.size === 0) resolve();
      else this.idleWaiters.push(resolve);
    });
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    });
    await Promise.race([idle, bound]);
    clearTimeout(timer);
    this.state = 'closed';
    const stillRunning = [...this.inFlight]
      .filter((dispatch) => dispatch.current !== undefined)
      .map((dispatch) => ({ eventName: dispatch.eventName, subscriber: dispatch.current as string }));
    if (stillRunning.length > 0) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          msg: 'event handlers still running when the shutdown drain timed out',
          timeoutMs,
          handlers: stillRunning,
        }),
      );
    }
    return { drained: stillRunning.length === 0, stillRunning };
  }

  /**
   * Makes the shutdown {@link drain} wait for `work` a handler left running after it returned.
   *
   * A handler is awaited before the next one is called, so one that has to wait for something
   * (an order whose commit is still in flight) starts that wait and returns. The drain sees only
   * handlers, so without this call the container is disposed while the wait goes on, and its next
   * resolution fails. Call it in the handler, as the work starts.
   *
   * The drain's bound holds for the work too, and work still running then is logged and returned
   * like a handler. Nothing changes for the work itself: it is not cancelled, and a rejection is
   * still the caller's to handle.
   */
  waitFor(work: Promise<unknown>, leftBy: EventHandlerInFlight): void {
    const tracked: InFlightDispatch = { eventName: leftBy.eventName, current: leftBy.subscriber };
    this.inFlight.add(tracked);
    const settled = (): void => this.finished(tracked);
    work.then(settled, settled);
  }

  /** Takes `tracked` off the running list, and lets a waiting drain go on once the list is empty. */
  private finished(tracked: InFlightDispatch): void {
    this.inFlight.delete(tracked);
    if (this.inFlight.size > 0 || this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private hasShutDown(): boolean {
    return this.state === 'closed';
  }

  /**
   * Calls the handlers subscribed when the dispatch began that are still
   * subscribed when it reaches them (issue #1987). Handlers are awaited one by
   * one, so the list can change mid-dispatch: iterating a snapshot keeps a late
   * subscriber from receiving the event in flight and an unsubscribe from
   * shifting the next handler out of reach, and the `active` check keeps a
   * handler removed before its turn from being called.
   *
   * Once a shutdown drain has begun no dispatch starts, and once it has stopped
   * waiting no further handler is called (issue #2500, {@link drain}).
   */
  private async dispatch(eventName: string, payload: unknown): Promise<void> {
    const list = this.handlers.get(eventName);
    if (!list || list.length === 0) return;
    if (this.state !== 'open') {
      console.warn(
        JSON.stringify({ level: 'warn', msg: 'event dispatch refused: the bus is shutting down', eventName }),
      );
      return;
    }
    const tracked: InFlightDispatch = { eventName, current: undefined };
    this.inFlight.add(tracked);
    try {
      for (const registration of [...list]) {
        if (!registration.active) continue;
        // Read through a call: the state changes while this loop awaits.
        if (this.hasShutDown()) {
          console.warn(
            JSON.stringify({
              level: 'warn',
              msg: 'event handler skipped: the bus has shut down',
              eventName,
              subscriber: registration.subscriber,
            }),
          );
          continue;
        }
        tracked.current = registration.subscriber;
        try {
          // A subscriber is its own module's code, not part of an erasure pass.
          await outsideGuard(() => registration.fn(payload));
        } catch (err) {
          // Handlers are isolated; one failure MUST NOT break the others or the emitter.
          // Logging is delegated to the Fastify request logger where available.
          console.warn(JSON.stringify({ level: 'warn', msg: 'event handler threw', eventName, error: String(err) }));
        }
        tracked.current = undefined;
      }
    } finally {
      this.finished(tracked);
    }
  }
}

/** Singleton used by the backend. Tests construct their own instance. */
export const eventBus = new EventBus();
