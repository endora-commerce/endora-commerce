/**
 * The carousel's own slide transition (`transitionMs`, `easing`): the timing
 * curves and the bounds, with no dependency. Unset, the shell keeps the
 * browser's native smooth scroll and none of this runs.
 */

import type { CarouselEasing } from '../../schema/component-types.js';

export type { CarouselEasing };

export const CAROUSEL_EASINGS: readonly CarouselEasing[] = ['ease', 'ease-in-out', 'linear'];

export const MIN_TRANSITION_MS = 200;
export const MAX_TRANSITION_MS = 2000;

/** A duration: `null` when unset or not a number (today's behaviour), else an integer in 200–2000 ms. */
export function clampTransitionMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(MAX_TRANSITION_MS, Math.max(MIN_TRANSITION_MS, Math.round(value)));
}

/** One of the easings, or `undefined`. */
export function easingOption(value: unknown): CarouselEasing | undefined {
  return typeof value === 'string' && CAROUSEL_EASINGS.includes(value as CarouselEasing) ? (value as CarouselEasing) : undefined;
}

/**
 * A CSS `cubic-bezier(x1, y1, x2, y2)` timing function: the progress at a
 * point in time, both 0–1. The curve's x is solved for the time by Newton's
 * method, falling back to bisection where the slope is too flat.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (time: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;
  const solveX = (x: number): number => {
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-7) return t;
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let low = 0;
    let high = 1;
    t = x;
    for (let i = 0; i < 64 && high - low > 1e-7; i += 1) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-7) return t;
      if (x > value) low = t;
      else high = t;
      t = (low + high) / 2;
    }
    return t;
  };
  return (time: number): number => (time <= 0 ? 0 : time >= 1 ? 1 : sampleY(solveX(time)));
}

const EASE = cubicBezier(0.25, 0.1, 0.25, 1);
const EASE_IN_OUT = cubicBezier(0.42, 0, 0.58, 1);
const LINEAR = (time: number): number => Math.min(1, Math.max(0, time));

/** The timing function of an easing; unset (or unknown) is CSS `ease`. */
export function carouselEasing(easing: CarouselEasing | undefined): (time: number) => number {
  if (easing === 'linear') return LINEAR;
  if (easing === 'ease-in-out') return EASE_IN_OUT;
  return EASE;
}
