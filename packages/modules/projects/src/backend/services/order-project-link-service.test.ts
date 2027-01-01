import { describe, expect, it } from 'vitest';
import { orderJoinRetryDelayMs } from './order-project-link-service.js';

const MINUTE = 60_000;

describe('orderJoinRetryDelayMs (223 research R-3)', () => {
  it.each([
    [1, MINUTE],
    [2, 5 * MINUTE],
    [3, 15 * MINUTE],
    [4, 60 * MINUTE],
    [50, 60 * MINUTE],
  ])('after failed attempt %i waits %i ms', (attempts, delay) => {
    expect(orderJoinRetryDelayMs(attempts)).toBe(delay);
  });
});
