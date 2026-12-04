import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2135 — the header language switcher (`LocaleLinks` in
 * `components/HeaderPreferenceSwitchers.tsx`) is a `<nav><ul><li><a>` list.
 * The storefront imports no Tailwind preflight and its Industria base resets no
 * lists, so the list kept the UA disc markers and 40px indent, the second marker
 * landed on the first label, and nothing marked the current language.
 *
 * A computed style cannot be read under SSR, so this holds the stylesheet rules
 * that own the fix. The rendered result was checked in a browser on the dev stack.
 */

const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const body = new RegExp(`(?:^|[}\\s/])${escape(selector)}\\s*\\{([^}]*)\\}`, 'm').exec(css)?.[1];
  if (body === undefined) throw new Error(`no rule for ${selector}`);
  return body;
}

function token(block: string, name: string): string | undefined {
  return new RegExp(`${escape(name)}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(block)?.[1];
}

function channel(hex: string, offset: number): number {
  const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function contrast(a: string, b: string): number {
  const lum = (hex: string): number =>
    0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SWITCHER = '.industria-topbar__switcher';

describe('header language switcher list styles (issue #2135)', () => {
  it('resets the list: no markers, no indent, no margin, laid out inline', () => {
    const body = rule(`${SWITCHER} ul`);
    expect(body).toMatch(/\blist-none\b/);
    expect(body).toMatch(/\bm-0\b/);
    expect(body).toMatch(/\bp-0\b/);
    expect(body).toMatch(/\bflex\b/);
    // The items are flex boxes, not `display: list-item`, so they draw no marker.
    expect(rule(`${SWITCHER} li`)).toMatch(/\bflex\b/);
  });

  it('separates the items with a hairline in the strip\'s own ink, not a literal colour', () => {
    const body = rule(`${SWITCHER} li + li::before`);
    expect(body).toMatch(/\bw-px\b/);
    expect(body).toMatch(/\bbg-current\b/);
    expect(body).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('marks the current language by more than colour: weight, underline and full opacity', () => {
    const body = rule(`${SWITCHER} a[aria-current="page"]`);
    expect(body).toMatch(/\bfont-semibold\b/);
    expect(body).toMatch(/\bunderline\b/);
    expect(body).toMatch(/\bopacity-100\b/);
  });

  it('underlines hovered links without fading them or changing their theme ink', () => {
    const body = rule('.industria-topbar a:hover');
    expect(body).toMatch(/\bunderline\b/);
    expect(body).toMatch(/\bunderline-offset-\[4px\]/);
    expect(body).not.toMatch(/\b(?:opacity-|text-)/);
  });

  it('gives every link a 24px minimum target (WCAG 2.2 SC 2.5.8)', () => {
    expect(rule(`${SWITCHER} a`)).toMatch(/\bmin-h-\[24px\]/);
  });

  it('shows the shared brand-600 focus outline at full opacity (WCAG 2.4.7)', () => {
    const body = rule(`${SWITCHER} a:focus-visible`);
    expect(body).toMatch(/\boutline-2\b/);
    expect(body).toMatch(/outline-\[color:var\(--brand-600\)\]/);
    // Keep full focus opacity even if the base link style changes later.
    expect(body).toMatch(/\bopacity-100\b/);
  });

  it('keeps that outline at 3:1 against the strip in every declared theme (SC 1.4.11)', () => {
    const strip = token(rule(':root'), '--ink-900');
    expect(strip).toBeDefined();
    const blocks = [
      { code: ':root', body: rule(':root') },
      ...[...css.matchAll(/:root\[data-theme='([a-z0-9-]+)'\]\s*\{([^}]*)\}/g)].map(([, code, body]) => ({
        code: code!,
        body: body!,
      })),
    ];
    for (const { code, body } of blocks) {
      const ring = token(body, '--brand-600');
      if (ring === undefined) continue;
      expect(contrast(ring, strip!), `${code}: brand-600 on the topbar`).toBeGreaterThanOrEqual(3);
    }
  });
});
