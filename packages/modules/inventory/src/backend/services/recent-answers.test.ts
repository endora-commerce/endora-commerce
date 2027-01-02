import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECENT_ANSWER_MS, RecentAnswers } from './recent-answers.js';

const ALL = { sql: '', params: [] };

describe('RecentAnswers (#4013)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads once for a minute, also for calls that arrive together', async () => {
    const read = vi.fn(async () => read.mock.calls.length);
    const answers = new RecentAnswers<number>();
    expect(await Promise.all([answers.get(ALL, read), answers.get(ALL, read)])).toEqual([1, 1]);
    vi.advanceTimersByTime(RECENT_ANSWER_MS - 1);
    expect(await answers.get(ALL, read)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await answers.get(ALL, read)).toBe(2);
  });

  it('keeps an answer for each visibility alone', async () => {
    const answers = new RecentAnswers<string>();
    const only = (id: string) => ({ sql: ' where sl.product_id = ?', params: [id] });
    expect(await answers.get(only('a'), async () => 'a')).toBe('a');
    expect(await answers.get(only('b'), async () => 'b')).toBe('b');
    expect(await answers.get(ALL, async () => 'all')).toBe('all');
  });

  it('does not keep a read that failed', async () => {
    const answers = new RecentAnswers<string>();
    await expect(answers.get(ALL, async () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await answers.get(ALL, async () => 'up')).toBe('up');
  });
});
