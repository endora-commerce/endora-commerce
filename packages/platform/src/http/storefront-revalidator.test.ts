import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachPlatformLogger } from '../kernel/logging.js';
import { StorefrontRevalidator, resetRevalidationWarnings } from './storefront-revalidator.js';

describe('StorefrontRevalidator', () => {
  beforeEach(() => resetRevalidationWarnings());
  it('is disabled (no-op) without a base URL or secret', async () => {
    const fetchFn = vi.fn();
    await new StorefrontRevalidator({ baseUrl: undefined, secret: 's', fetchFn }).revalidate(['ga:config']);
    await new StorefrontRevalidator({ baseUrl: 'http://x', secret: undefined, fetchFn }).revalidate(['ga:config']);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('POSTs the tags with the shared secret header when configured', async () => {
    // `Parameters<typeof fetch>` rather than `RequestInfo`/`RequestInit` by name: the
    // option this stands in for is declared `typeof fetch`, and the two DOM aliases were
    // ambient in `backend`'s program by accident rather than by a `lib` this package sets.
    type FetchArgs = Parameters<typeof fetch>;
    const fetchFn = vi.fn(async (_u: FetchArgs[0], _i?: FetchArgs[1]) => new Response(null, { status: 200 }));
    await new StorefrontRevalidator({
      baseUrl: 'http://storefront:3010',
      secret: 'sekret',
      fetchFn: fetchFn as unknown as typeof fetch,
    }).revalidate(['ga:config']);
    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe('http://storefront:3010/api/revalidate');
    expect(init?.method).toBe('POST');
    expect((init!.headers as Record<string, string>)['x-revalidate-secret']).toBe('sekret');
    expect(JSON.parse((init!).body as string)).toEqual({ tags: ['ga:config'] });
  });

  it('swallows transport errors (best-effort)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('unreachable');
    });
    await expect(
      new StorefrontRevalidator({
        baseUrl: 'http://x',
        secret: 's',
        fetchFn: fetchFn as unknown as typeof fetch,
      }).revalidate(['ga:config']),
    ).resolves.toBeUndefined();
  });

  // R19C (T271): a refused call (a secret the storefront does not share answers 401) was silent,
  // and every publish then waited out the storefront's time window. It is logged now.
  it('logs a refused call with its status', async () => {
    const warn = vi.fn();
    const fetchFn = vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401 }));
    await new StorefrontRevalidator({
      baseUrl: 'http://x',
      secret: 's',
      fetchFn: fetchFn as unknown as typeof fetch,
      logger: { warn },
    }).revalidate(['cms:page:about']);
    expect(warn).toHaveBeenCalledOnce();
    const [obj, msg] = warn.mock.calls[0]!;
    expect(obj).toMatchObject({ status: 401, tags: ['cms:page:about'] });
    expect(String(msg)).toContain('[storefront-revalidate]');
  });

  // Issue #3014: the timeout is logged as it happens, by the line that starts its pause.
  it('gives up on a storefront that does not answer within the timeout, and logs it', async () => {
    const warn = vi.fn();
    const fetchFn = vi.fn(
      (_url: unknown, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const started = Date.now();
    await new StorefrontRevalidator({
      baseUrl: 'http://x',
      secret: 's',
      fetchFn: fetchFn as unknown as typeof fetch,
      logger: { warn },
      timeoutMs: 30,
    }).revalidate(['cms:page:about']);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatchObject({ tags: ['cms:page:about'] });
  });

  it('does nothing for an empty tag list', async () => {
    const fetchFn = vi.fn();
    await new StorefrontRevalidator({ baseUrl: 'http://x', secret: 's', fetchFn }).revalidate([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('logs a non-2xx answer as a failure, naming the status and never the secret (security M2)', async () => {
    const warn = vi.fn();
    const fetchFn = vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401 }));
    await expect(
      new StorefrontRevalidator({
        baseUrl: 'http://x',
        secret: 'sekret',
        fetchFn: fetchFn as unknown as typeof fetch,
        logger: { warn },
      }).revalidate(['ga:config']),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const [obj, msg] = warn.mock.calls[0]!;
    expect(obj).toMatchObject({ status: 401 });
    expect(JSON.stringify([obj, msg])).not.toContain('sekret');
  });

  it('bounds the call with a timeout signal, and logs a transport failure', async () => {
    const warn = vi.fn();
    type FetchArgs = Parameters<typeof fetch>;
    const fetchFn = vi.fn(async (_u: FetchArgs[0], _i?: FetchArgs[1]) => {
      throw new Error('aborted');
    });
    await new StorefrontRevalidator({
      baseUrl: 'http://x',
      secret: 's',
      fetchFn: fetchFn as unknown as typeof fetch,
      logger: { warn },
    }).revalidate(['ga:config']);
    expect(fetchFn.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  // Issue #112 — every write revalidates, so a storefront that refuses them all
  // would otherwise put one warning per write into the log.
  describe('identical warnings are rate-limited', () => {
    type Clock = { now: number };
    const refusing = (status: number) =>
      vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;
    const revalidator = (
      clock: Clock,
      warn: (obj: unknown, msg: string) => void,
      fetchFn: typeof fetch,
      baseUrl = 'http://shop',
    ) =>
      new StorefrontRevalidator({
        baseUrl,
        secret: 'sekret',
        fetchFn,
        logger: { warn },
        now: () => clock.now,
      });

    it('logs the first refusal, holds the repeats for a minute, then reports how many it held', async () => {
      const clock = { now: 0 };
      const warn = vi.fn();
      const subject = revalidator(clock, warn, refusing(401));
      await subject.revalidate(['a']);
      clock.now = 1_000;
      await subject.revalidate(['b']);
      clock.now = 59_999;
      await subject.revalidate(['c']);
      expect(warn).toHaveBeenCalledOnce();
      clock.now = 60_000;
      await subject.revalidate(['d']);
      expect(warn).toHaveBeenCalledTimes(2);
      const [obj] = warn.mock.calls[1]!;
      expect(obj).toMatchObject({ status: 401, tags: ['d'], suppressed: 2 });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('sekret');
    });

    it('holds repeats across instances: a composition that builds one per call is still bounded', async () => {
      const clock = { now: 0 };
      const warn = vi.fn();
      await revalidator(clock, warn, refusing(401)).revalidate(['a']);
      await revalidator(clock, warn, refusing(401)).revalidate(['b']);
      expect(warn).toHaveBeenCalledOnce();
    });

    it('a different status, a transport failure or another storefront is not a repeat', async () => {
      const clock = { now: 0 };
      const warn = vi.fn();
      await revalidator(clock, warn, refusing(401)).revalidate(['a']);
      await revalidator(clock, warn, refusing(500)).revalidate(['a']);
      await revalidator(clock, warn, refusing(401), 'http://other-shop').revalidate(['a']);
      const unreachable = vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch;
      await revalidator(clock, warn, unreachable).revalidate(['a']);
      await revalidator(clock, warn, unreachable).revalidate(['a']);
      expect(warn).toHaveBeenCalledTimes(4);
    });

    it('a success ends the run of failures, so the next refusal is logged at once', async () => {
      const clock = { now: 0 };
      const warn = vi.fn();
      await revalidator(clock, warn, refusing(401)).revalidate(['a']);
      await revalidator(clock, warn, refusing(200)).revalidate(['a']);
      clock.now = 1_000;
      await revalidator(clock, warn, refusing(401)).revalidate(['a']);
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });

  // Issue #3014 — a storefront that accepts the connection but never answers made every
  // call wait out its own timeout, one after another. After a timeout the storefront's
  // calls are paused instead; what the pause held back is sent when it ends.
  describe('a timeout pauses that storefront', () => {
    type FetchArgs = Parameters<typeof fetch>;
    let hanging: Set<string>;
    let fetchFn: ReturnType<typeof vi.fn<(u: FetchArgs[0], i?: FetchArgs[1]) => Promise<Response>>>;
    let warn: ReturnType<typeof vi.fn<(obj: unknown, msg: string) => void>>;
    let unhandled: ReturnType<typeof vi.fn<(reason: unknown) => void>>;

    const subject = (baseUrl = 'http://shop') =>
      new StorefrontRevalidator({
        baseUrl,
        secret: 'sekret',
        fetchFn: fetchFn as unknown as typeof fetch,
        logger: { warn },
        timeoutMs: 5_000,
        pauseMs: 30_000,
      });
    /** Tags each call to `baseUrl` carried, in order. */
    const sent = (baseUrl = 'http://shop') =>
      fetchFn.mock.calls
        .filter(([url]) => String(url).startsWith(baseUrl))
        .map(([, init]) => (JSON.parse(init!.body as string) as { tags: string[] }).tags);
    /** One call that waits out the timeout. */
    const timeOut = async (revalidator: StorefrontRevalidator, tags: string[]) => {
      const call = revalidator.revalidate(tags);
      await vi.advanceTimersByTimeAsync(5_000);
      await call;
    };
    /** Let the pause end, and the send it starts wait out its timeout if the storefront still hangs. */
    const endPause = async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(5_000);
    };
    const lines = () => warn.mock.calls.map(([obj, msg]) => ({ obj: obj as Record<string, unknown>, msg: String(msg) }));

    beforeEach(() => {
      vi.useFakeTimers();
      hanging = new Set(['http://shop']);
      warn = vi.fn();
      unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      fetchFn = vi.fn((url: FetchArgs[0], init?: FetchArgs[1]) => {
        if (![...hanging].some((base) => String(url).startsWith(base))) {
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      });
    });
    afterEach(async () => {
      resetRevalidationWarnings();
      vi.useRealTimers();
      // An unhandled rejection is reported on a later turn of the event loop.
      await new Promise((resolve) => setImmediate(resolve));
      process.off('unhandledRejection', unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('skips the next calls to the same storefront during the pause, without waiting', async () => {
      await timeOut(subject(), ['cms:page:1']);
      const started = Date.now();
      await subject().revalidate(['cms:page:2']);
      await subject().revalidate(['cms:page:3']);
      expect(Date.now() - started).toBe(0);
      expect(sent()).toEqual([['cms:page:1']]);
    });

    it('leaves another storefront unaffected', async () => {
      await timeOut(subject(), ['cms:page:1']);
      await subject('http://other-shop').revalidate(['cms:page:2']);
      expect(sent('http://other-shop')).toEqual([['cms:page:2']]);
    });

    it('sends the stalled call and a change made during the pause once it ends, without duplicates', async () => {
      await timeOut(subject(), ['cms:page:1', 'cms:pages']);
      await subject().revalidate(['cms:page:2', 'cms:pages']);
      await subject().revalidate(['cms:page:2']);
      hanging.clear();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(sent()).toEqual([['cms:page:1', 'cms:pages']]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sent()).toEqual([['cms:page:1', 'cms:pages'], ['cms:page:1', 'cms:pages', 'cms:page:2']]);
    });

    it('logs one line when the pause starts, and one when it ends with the counts', async () => {
      const many = Array.from({ length: 300 }, (_, i) => `seo:meta:${i}`);
      await timeOut(subject(), many);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]!.msg).toContain('[storefront-revalidate]');
      expect(lines()[0]!.obj).toMatchObject({ pausedMs: 30_000, tagCount: 300 });
      expect((lines()[0]!.obj.tags as string[]).length).toBeLessThanOrEqual(5);
      for (let i = 0; i < 50; i += 1) await subject().revalidate([`cms:page:${i}`, `cms:page:${i}:x`]);
      expect(lines()).toHaveLength(1);
      hanging.clear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(lines()).toHaveLength(2);
      expect(lines()[1]!.msg).toContain('[storefront-revalidate]');
      expect(lines()[1]!.obj).toMatchObject({ skippedCalls: 50, skippedTagCount: 100, resentTagCount: 400, droppedTagCount: 0 });
      expect((lines()[1]!.obj.skippedTags as string[]).length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('sekret');
    });

    it('writes no closing line when nothing was skipped, and still sends the stalled call', async () => {
      await timeOut(subject(), ['cms:page:1']);
      hanging.clear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(lines()).toHaveLength(1);
      expect(sent()).toEqual([['cms:page:1'], ['cms:page:1']]);
    });

    it('sends one timed-out call of 1,000 tags again whole, the size callers already send at once', async () => {
      const large = Array.from({ length: 1_000 }, (_, i) => `catalog:product:${i}`);
      await timeOut(subject(), large);
      hanging.clear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sent()).toEqual([large, large]);
      expect(lines()).toHaveLength(1);
    });

    it('holds at most 2,000 tags and names the rest, left to their cache time, in the closing line', async () => {
      await timeOut(subject(), Array.from({ length: 1_600 }, (_, i) => `a:${i}`));
      await subject().revalidate(Array.from({ length: 650 }, (_, i) => `b:${i}`));
      hanging.clear();
      await vi.advanceTimersByTimeAsync(30_000);
      const resent = sent()[1]!;
      expect(resent).toHaveLength(2_000);
      expect(resent.slice(0, 1_600)).toEqual(Array.from({ length: 1_600 }, (_, i) => `a:${i}`));
      expect(lines()[1]!.obj).toMatchObject({ resentTagCount: 2_000, droppedTagCount: 250 });
      expect(lines()[1]!.msg).toContain('cache time');
    });

    it('a send that times out again starts a new pause, keeps its tags for one more send, then drops them', async () => {
      await timeOut(subject(), ['cms:page:1']);
      // The send at the end of the first pause times out: a second pause starts.
      await endPause();
      expect(sent()).toEqual([['cms:page:1'], ['cms:page:1']]);
      expect(lines()).toHaveLength(2);
      expect(lines()[1]!.obj).toMatchObject({ tags: ['cms:page:1'] });
      // A change during the second pause is new.
      await subject().revalidate(['cms:page:2']);
      // The send at the end of the second pause carries both, and times out too.
      await endPause();
      expect(sent()[2]).toEqual(['cms:page:1', 'cms:page:2']);
      // The third pause keeps only the new tag; the old one is left to its cache time.
      hanging.clear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sent()[3]).toEqual(['cms:page:2']);
      expect(sent()).toHaveLength(4);
      expect(lines().at(-1)!.obj).toMatchObject({ droppedTagCount: 1 });
    });

    it('a send that fails at the end of a pause never becomes an unhandled rejection', async () => {
      const throwingWarn = vi.fn(() => {
        throw new Error('logger down');
      });
      await timeOut(subject(), ['cms:page:1']);
      warn.mockImplementation(throwingWarn);
      hanging.clear();
      fetchFn.mockImplementationOnce(async () => {
        throw new Error('ECONNRESET');
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sent()).toEqual([['cms:page:1'], ['cms:page:1']]);
      expect(throwingWarn).toHaveBeenCalled();
    });

    it('resumes calls once the pause is over', async () => {
      await timeOut(subject(), ['cms:page:1']);
      await vi.advanceTimersByTimeAsync(29_999);
      await subject().revalidate(['cms:page:2']);
      expect(sent()).toEqual([['cms:page:1']]);
      hanging.clear();
      await vi.advanceTimersByTimeAsync(1);
      await subject().revalidate(['cms:page:3']);
      expect(sent()).toEqual([['cms:page:1'], ['cms:page:1', 'cms:page:2'], ['cms:page:3']]);
    });

    it('a failure that is not a timeout does not pause', async () => {
      hanging.clear();
      fetchFn.mockImplementationOnce(async () => {
        throw new Error('ECONNREFUSED');
      });
      await subject().revalidate(['cms:page:1']);
      await subject().revalidate(['cms:page:2']);
      expect(sent()).toEqual([['cms:page:1'], ['cms:page:2']]);
    });
  });

  it('a refusal logs the tag count and a few example tags, not every tag', async () => {
    const warn = vi.fn();
    const many = Array.from({ length: 1_000 }, (_, i) => `seo:meta:${i}`);
    await new StorefrontRevalidator({
      baseUrl: 'http://x',
      secret: 's',
      fetchFn: vi.fn(async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
      logger: { warn },
    }).revalidate(many);
    const [obj] = warn.mock.calls[0]! as [Record<string, unknown>];
    expect(obj).toMatchObject({ status: 500, tagCount: 1_000 });
    expect(obj.tags).toEqual(many.slice(0, 5));
  });

  // Issue #112 — two compositions build a revalidator per call with no logger, and a
  // refusal through them was silent. Without one it reports to the platform logger.
  describe('without a logger of its own', () => {
    let detach: (() => void) | undefined;
    afterEach(() => detach?.());

    it('warns through the platform logger', async () => {
      const warn = vi.fn();
      detach = attachPlatformLogger({ info: vi.fn(), warn, error: vi.fn() });
      await new StorefrontRevalidator({
        baseUrl: 'http://x',
        secret: 'sekret',
        fetchFn: vi.fn(async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
      }).revalidate(['catalog:categories']);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]![0]).toMatchObject({ status: 401 });
    });
  });
});
