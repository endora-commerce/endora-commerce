import { describe, expect, it, vi } from 'vitest';
import { EventBus, type EventBase } from './bus.js';

/**
 * Issue #1926 (`specs/186-aggregate-ports/` research R-16.1) — `afterScope`
 * defers work to the moment the enclosing `run` scope has succeeded, which on
 * the Command path is the moment the transaction has committed. The deferred
 * work runs, awaited, **before** the scope's buffered events dispatch, so a
 * subscriber never observes what the deferred work was there to replace (D-93).
 */

interface Ping extends EventBase {
  readonly n: number;
}

function harness() {
  const bus = new EventBus<{ ping: Ping }>();
  const log: string[] = [];
  bus.on('ping', (payload) => {
    log.push(`event:${payload.n}`);
  });
  const ping = (n: number): Ping => ({ eventId: `e${n}`, occurredAt: new Date(0).toISOString(), n });
  return { bus, log, ping };
}

describe('EventBus.afterScope', () => {
  it('inside a scope, runs after the scope function resolves and before the buffered events', async () => {
    const { bus, log, ping } = harness();
    await bus.run(async () => {
      bus.emit('ping', ping(1));
      await bus.afterScope(async () => {
        log.push('deferred:1');
      });
      await bus.afterScope(() => {
        log.push('deferred:2');
      });
      log.push('scope body done');
    });
    expect(log).toEqual(['scope body done', 'deferred:1', 'deferred:2', 'event:1']);
  });

  it('awaits each deferred function before the next and before any event', async () => {
    const { bus, log, ping } = harness();
    await bus.run(async () => {
      bus.emit('ping', ping(1));
      await bus.afterScope(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push('slow');
      });
      await bus.afterScope(() => {
        log.push('fast');
      });
    });
    expect(log).toEqual(['slow', 'fast', 'event:1']);
  });

  it('discards the deferred functions, like the events, when the scope throws', async () => {
    const { bus, log, ping } = harness();
    await expect(
      bus.run(async () => {
        bus.emit('ping', ping(1));
        await bus.afterScope(() => {
          log.push('deferred');
        });
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(log).toEqual([]);
  });

  it('outside any scope, runs immediately and is awaited', async () => {
    const { bus, log } = harness();
    await bus.afterScope(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push('deferred');
    });
    expect(log).toEqual(['deferred']);
  });

  it('inside a scope, resolves at once without running the function', async () => {
    const { bus, log } = harness();
    await bus.run(async () => {
      await bus.afterScope(() => {
        log.push('deferred');
      });
      log.push('after the call');
    });
    expect(log).toEqual(['after the call', 'deferred']);
  });

  it('belongs to the innermost scope: a nested scope runs its own on its own success', async () => {
    const { bus, log, ping } = harness();
    await bus.run(async () => {
      await bus.afterScope(() => {
        log.push('outer deferred');
      });
      await bus.run(async () => {
        bus.emit('ping', ping(2));
        await bus.afterScope(() => {
          log.push('inner deferred');
        });
      });
      log.push('outer body done');
    });
    expect(log).toEqual(['inner deferred', 'event:2', 'outer body done', 'outer deferred']);
  });

  it('a deferred function that throws is logged like a failing handler; the rest run and the events dispatch', async () => {
    const { bus, log, ping } = harness();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await bus.run(async () => {
        bus.emit('ping', ping(1));
        await bus.afterScope(() => {
          throw new Error('drop failed');
        });
        await bus.afterScope(() => {
          log.push('later deferred');
        });
      });
      expect(log).toEqual(['later deferred', 'event:1']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(warn.mock.calls[0]![0] as string)).toEqual({
        level: 'warn',
        msg: 'deferred scope work threw',
        error: 'Error: drop failed',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('outside a scope, a deferred function that throws is logged and does not reject', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { bus } = harness();
      await expect(
        bus.afterScope(() => {
          throw new Error('drop failed');
        }),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('EventBus.run (unchanged behaviour)', () => {
  it('buffers events until the scope resolves and drops them on a throw', async () => {
    const { bus, log, ping } = harness();
    await bus.run(async () => {
      bus.emit('ping', ping(1));
      expect(log).toEqual([]);
    });
    expect(log).toEqual(['event:1']);
    await expect(
      bus.run(async () => {
        bus.emit('ping', ping(2));
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(log).toEqual(['event:1']);
  });

  it('dispatches immediately outside a scope', () => {
    const { bus, log, ping } = harness();
    bus.emit('ping', ping(3));
    expect(log).toEqual(['event:3']);
  });
});

/**
 * Issue #1987, defect 1 — a dispatch calls the handlers that were subscribed
 * when it began and are still subscribed when it reaches them. A handler
 * subscribed while an earlier one is awaited does not receive the event in
 * flight, a handler removed before it is reached is not called, and removing
 * a handler never makes the dispatch skip the one after it.
 */
describe('EventBus dispatch — handlers subscribed or removed while it runs', () => {
  interface Pong extends EventBase {
    readonly n: number;
  }
  const ping = (n: number): Ping => ({ eventId: `ping-${n}`, occurredAt: new Date(0).toISOString(), n });
  const pong = (n: number): Pong => ({ eventId: `pong-${n}`, occurredAt: new Date(0).toISOString(), n });

  /** A handler that stays suspended until `release()` and reports when it was entered. */
  function gatedHandler() {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wasEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const handler = async (): Promise<void> => {
      entered();
      await gate;
    };
    return { handler, release, wasEntered };
  }

  /** Lets every queued microtask and the current macrotask turn finish. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it('outside a scope, a handler subscribed while an earlier one is awaited does not receive the event in flight', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const received: number[] = [];
    const slow = gatedHandler();
    bus.on('ping', slow.handler);

    bus.emit('ping', ping(1));
    await slow.wasEntered;
    bus.on('ping', (payload) => {
      received.push(payload.n);
    });
    slow.release();
    await settle();
    expect(received).toEqual([]);

    bus.emit('ping', ping(2));
    await settle();
    expect(received).toEqual([2]);
  });

  it('inside a scope, a handler subscribed while an earlier one is awaited does not receive the event in flight', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const received: number[] = [];
    const slow = gatedHandler();
    bus.on('ping', slow.handler);

    const scoped = bus.run(async () => {
      bus.emit('ping', ping(1));
    });
    await slow.wasEntered;
    bus.on('ping', (payload) => {
      received.push(payload.n);
    });
    slow.release();
    await scoped;
    expect(received).toEqual([]);

    await bus.run(async () => {
      bus.emit('ping', ping(2));
    });
    expect(received).toEqual([2]);
  });

  it('a handler that unsubscribes itself does not make the dispatch skip the next handler', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const called: string[] = [];
    const offFirst = bus.on('ping', () => {
      offFirst();
      called.push('h1');
    });
    bus.on('ping', () => {
      called.push('h2');
    });
    bus.on('ping', () => {
      called.push('h3');
    });

    await bus.run(async () => {
      bus.emit('ping', ping(1));
    });
    expect(called).toEqual(['h1', 'h2', 'h3']);

    called.length = 0;
    await bus.run(async () => {
      bus.emit('ping', ping(2));
    });
    expect(called).toEqual(['h2', 'h3']);
  });

  it('a handler removed by an earlier handler before the dispatch reaches it is not called', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const called: string[] = [];
    let offSecond: () => void = () => undefined;
    bus.on('ping', () => {
      offSecond();
      called.push('h1');
    });
    offSecond = bus.on('ping', () => {
      called.push('h2');
    });
    bus.on('ping', () => {
      called.push('h3');
    });

    await bus.run(async () => {
      bus.emit('ping', ping(1));
    });
    expect(called).toEqual(['h1', 'h3']);
  });

  it('inside a scope, an event a handler emits while dispatching is dispatched before run resolves', async () => {
    const bus = new EventBus<{ ping: Ping; pong: Pong }>();
    const log: string[] = [];
    bus.on('ping', (payload) => {
      log.push(`ping:${payload.n}`);
      bus.emit('pong', pong(payload.n));
    });
    bus.on('pong', (payload) => {
      log.push(`pong:${payload.n}`);
    });

    await bus.run(async () => {
      bus.emit('ping', ping(1));
    });
    expect(log).toEqual(['ping:1', 'pong:1']);
  });

  it('a function subscribed twice and unsubscribed once is called once', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const handler = vi.fn();
    bus.on('ping', handler);
    const off = bus.on('ping', handler);
    off();

    await bus.run(async () => {
      bus.emit('ping', ping(1));
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

/**
 * Issue #2500 — a shutdown stops the bus from starting new dispatches, waits
 * for the ones already running with a bound, and only then lets the
 * composition dispose its container. awilix 14 refuses uncached resolutions
 * while a container disposes, so a handler still running at that point would
 * lose its work.
 */
describe('EventBus.drain — shutdown', () => {
  interface Pong extends EventBase {
    readonly n: number;
  }
  const ping = (n: number): Ping => ({ eventId: `ping-${n}`, occurredAt: new Date(0).toISOString(), n });
  const pong = (n: number): Pong => ({ eventId: `pong-${n}`, occurredAt: new Date(0).toISOString(), n });

  function gate() {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, released };
  }

  function captureWarnings() {
    const lines: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      lines.push(JSON.parse(String(line)) as Record<string, unknown>);
    });
    return { lines, restore: () => spy.mockRestore() };
  }

  it('resolves at once when nothing is in flight', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    await expect(bus.drain()).resolves.toEqual({ drained: true, stillRunning: [] });
  });

  it('waits for a handler already running, and the rest of its dispatch, before resolving', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const log: string[] = [];
    const first = gate();
    bus.on('ping', async () => {
      log.push('first:start');
      await first.released;
      log.push('first:done');
    });
    bus.on('ping', () => {
      log.push('second');
    });

    bus.emit('ping', ping(1));
    const drained = bus.drain();
    let settled = false;
    void drained.then(() => (settled = true));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    first.release();
    await expect(drained).resolves.toEqual({ drained: true, stillRunning: [] });
    expect(log).toEqual(['first:start', 'first:done', 'second']);
  });

  it('waits for work a handler left running after it returned, a failing one included', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const late = [gate(), gate()];
    bus.on('ping', () => {
      bus.waitFor(late[0]!.released, { eventName: 'ping', subscriber: 'first' });
      const failing = late[1]!.released.then(() => Promise.reject(new Error('the work is the caller’s to handle')));
      failing.catch(() => undefined);
      bus.waitFor(failing, { eventName: 'ping', subscriber: 'second' });
    });
    bus.emit('ping', ping(1));

    const drained = bus.drain();
    let settled = false;
    void drained.then(() => (settled = true));
    late[0]!.release();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    late[1]!.release();
    await expect(drained).resolves.toEqual({ drained: true, stillRunning: [] });
  });

  it('names the work still running when the bound is hit', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const warnings = captureWarnings();
    try {
      const left = { eventName: 'an order, read again', subscriber: 'crm' };
      bus.waitFor(new Promise(() => undefined), left);
      await expect(bus.drain({ timeoutMs: 10 })).resolves.toEqual({ drained: false, stillRunning: [left] });
      expect(warnings.lines).toEqual([expect.objectContaining({ timeoutMs: 10, handlers: [left] })]);
    } finally {
      warnings.restore();
    }
  });

  it('does not run a dispatch that starts after the drain began, and logs it', async () => {
    const warnings = captureWarnings();
    try {
      const bus = new EventBus<{ ping: Ping }>();
      const handler = vi.fn();
      bus.on('ping', handler, { subscriber: 'fixture' });

      const drained = bus.drain();
      bus.emit('ping', ping(1));
      await bus.run(async () => {
        bus.emit('ping', ping(2));
      });
      await drained;

      expect(handler).not.toHaveBeenCalled();
      expect(warnings.lines.filter((l) => l.msg === 'event dispatch refused: the bus is shutting down')).toEqual([
        expect.objectContaining({ eventName: 'ping' }),
        expect.objectContaining({ eventName: 'ping' }),
      ]);
    } finally {
      warnings.restore();
    }
  });

  it('does not run an event an in-flight handler emits during the drain', async () => {
    const warnings = captureWarnings();
    try {
      const bus = new EventBus<{ ping: Ping; pong: Pong }>();
      const first = gate();
      const pongHandler = vi.fn();
      bus.on('ping', async (payload) => {
        await first.released;
        bus.emit('pong', pong(payload.n));
      });
      bus.on('pong', pongHandler);

      bus.emit('ping', ping(1));
      const drained = bus.drain();
      first.release();
      await expect(drained).resolves.toEqual({ drained: true, stillRunning: [] });

      expect(pongHandler).not.toHaveBeenCalled();
      expect(warnings.lines).toContainEqual(
        expect.objectContaining({ msg: 'event dispatch refused: the bus is shutting down', eventName: 'pong' }),
      );
    } finally {
      warnings.restore();
    }
  });

  it('stops waiting at the bound, names the handlers still running, and runs none after it', async () => {
    const warnings = captureWarnings();
    try {
      const bus = new EventBus<{ ping: Ping }>();
      const stuck = gate();
      const later = vi.fn();
      bus.on('ping', () => stuck.released, { subscriber: 'slow_module' });
      bus.on('ping', later, { subscriber: 'later_module' });

      bus.emit('ping', ping(1));
      const result = await bus.drain({ timeoutMs: 20 });

      expect(result).toEqual({
        drained: false,
        stillRunning: [{ eventName: 'ping', subscriber: 'slow_module' }],
      });
      expect(warnings.lines).toContainEqual(
        expect.objectContaining({
          msg: 'event handlers still running when the shutdown drain timed out',
          timeoutMs: 20,
          handlers: [{ eventName: 'ping', subscriber: 'slow_module' }],
        }),
      );

      // The stuck handler finishes after the bound: the rest of its dispatch
      // would start while the container disposes, so it does not run.
      stuck.release();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(later).not.toHaveBeenCalled();
      expect(warnings.lines).toContainEqual(
        expect.objectContaining({
          msg: 'event handler skipped: the bus has shut down',
          eventName: 'ping',
          subscriber: 'later_module',
        }),
      );
    } finally {
      warnings.restore();
    }
  });

  it('names a handler subscribed without a subscriber label by its function name', async () => {
    const warnings = captureWarnings();
    try {
      const bus = new EventBus<{ ping: Ping }>();
      const stuck = gate();
      bus.on('ping', async function recordPing() {
        await stuck.released;
      });
      bus.emit('ping', ping(1));
      const result = await bus.drain({ timeoutMs: 10 });
      expect(result.stillRunning).toEqual([{ eventName: 'ping', subscriber: 'recordPing' }]);
      stuck.release();
    } finally {
      warnings.restore();
    }
  });

  it('can be called twice; the second call waits for the same in-flight handlers', async () => {
    const bus = new EventBus<{ ping: Ping }>();
    const first = gate();
    const done = vi.fn();
    bus.on('ping', async () => {
      await first.released;
      done();
    });
    bus.emit('ping', ping(1));
    const a = bus.drain();
    const b = bus.drain();
    first.release();
    await expect(Promise.all([a, b])).resolves.toEqual([
      { drained: true, stillRunning: [] },
      { drained: true, stillRunning: [] },
    ]);
    expect(done).toHaveBeenCalledTimes(1);
  });
});
