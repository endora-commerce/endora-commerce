import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2781 — two pieces of small secondary text on every storefront page fell under the
 * WCAG 2.2 AA floor of 4.5:1, and the read-only conformance run reported them on every page:
 *
 * - the header's brand tagline (`.industria-header__brand small`), painted `text-subtle`
 *   (then #a1a1aa) on the white header — 2.56:1 at 10px;
 * - the footer's legal line and "built with" line, painted #71717a on the #18181b footer —
 *   3.66:1 at 12px.
 *
 * Both are read here from the rules that paint them, against the background that sits behind
 * them, in every theme and in dark mode.
 *
 * Issue #2835 — the `text-subtle` and `text-muted` tokens themselves, on every surface a theme sets.
 *
 * Issue #2914 — the accent as text, `--accent-text`, on the same surfaces.
 */
const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');
const footer = readFileSync(resolve(__dirname, '../../components/Footer.tsx'), 'utf8');
type Color = [number, number, number];
const FLOOR = 4.5;

function rgb(hex: string): Color {
  const digits = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!digits) throw new Error(`unsupported CSS colour: ${hex}`);
  return [0, 2, 4].map((n) => parseInt(digits.slice(n, n + 2), 16)) as Color;
}

function contrast(a: Color, b: Color): number {
  const luminance = (color: Color): number =>
    color.reduce((sum, value, n) => {
      const v = value / 255;
      const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      return sum + linear * [0.2126, 0.7152, 0.0722][n]!;
    }, 0);
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = new RegExp(`(?:^|[}\\s/])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css)?.[1];
  if (body === undefined) throw new Error(`missing CSS rule: ${selector}`);
  return body;
}

const themes = [...css.matchAll(/:root\[data-theme='([a-z0-9-]+)'\]\s*\{/g)].map(([, name]) => name!);

function token(name: string, theme: string, dark: boolean): Color {
  const blocks = [block(':root'), block(`:root[data-theme='${theme}']`), ...(dark ? [block(':root.is-dark')] : [])];
  const value = blocks.reduce<string | undefined>(
    (current, body) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(body)?.[1] ?? current,
    undefined,
  );
  if (!value) throw new Error(`missing ${name} in ${theme}${dark ? ' dark' : ' light'} tokens`);
  return rgb(value);
}

const SEMANTIC: Record<string, string> = {
  fg: '--ink-900',
  'fg-soft': '--ink-700',
  muted: '--ink-500',
  subtle: '--ink-400',
  surface: '--surface',
};

/** The last `text-*` / `bg-*` colour utility an `@apply` rule names. */
function applied(selector: string, property: 'text' | 'bg', theme: string, dark: boolean): Color {
  const utilities = block(selector).match(/@apply\s+([^;]+);/)?.[1]?.trim().split(/\s+/) ?? [];
  const value = utilities
    .filter((part) => part.startsWith(`${property}-`))
    .map((part) => part.slice(property.length + 1))
    .filter((part) => SEMANTIC[part] !== undefined || /^\[#[0-9a-f]{6}\]$/i.test(part))
    .at(-1);
  if (value === undefined) throw new Error(`${selector} paints no ${property} colour`);
  const hex = /^\[(#[0-9a-f]{6})\]$/i.exec(value)?.[1];
  return hex ? rgb(hex) : token(SEMANTIC[value]!, theme, dark);
}

/** The `text-[#…]` colour on the JSX element whose class list contains `marker`. */
function footerText(marker: string): Color {
  const classes = [...footer.matchAll(/className="([^"]*)"/g)].map(([, c]) => c!).find((c) => c.includes(marker));
  const hex = classes && /(?:^|\s)text-\[(#[0-9a-f]{6})\]/i.exec(classes)?.[1];
  if (!hex) throw new Error(`no text colour on the footer element marked ${marker}`);
  return rgb(hex);
}

function footerBackgrounds(): Color[] {
  const classes = /<footer className="([^"]*)"/.exec(footer)?.[1] ?? '';
  return [...classes.matchAll(/(?:^|\s)(?:dark:)?bg-\[(#[0-9a-f]{6})\]/gi)].map(([, hex]) => rgb(hex!));
}

describe('small secondary text in the storefront chrome meets 4.5:1 (#2781)', () => {
  it('reads at least one theme', () => {
    expect(themes.length).toBeGreaterThan(0);
  });

  for (const theme of themes) {
    for (const dark of [false, true]) {
      it(`the header brand tagline, ${theme} ${dark ? 'dark' : 'light'}`, () => {
        const text = applied('.industria-header__brand small', 'text', theme, dark);
        const background = applied('.industria-header', 'bg', theme, dark);
        expect(contrast(text, background)).toBeGreaterThanOrEqual(FLOOR);
      });
    }
  }

  // Every background a page can put behind these tokens: the page itself, a card or a panel, a
  // tinted row, header cell or search field, and the pale brand tint of a selected row.
  for (const theme of themes) {
    for (const dark of [false, true]) {
      for (const surface of ['--bg', '--surface', '--surface-alt', ...(dark ? [] : ['--brand-50'])]) {
        it(`subtle, muted and body text on ${surface}, ${theme} ${dark ? 'dark' : 'light'}: readable, and in that order (#2835)`, () => {
          const on = (name: string): number => contrast(token(SEMANTIC[name]!, theme, dark), token(surface, theme, dark));
          expect(on('subtle')).toBeGreaterThanOrEqual(FLOOR);
          expect(on('muted')).toBeGreaterThan(on('subtle'));
          // Told apart from the body text at a glance, not only by a measurement.
          expect(on('fg-soft') / on('muted')).toBeGreaterThan(1.15);
        });
      }
    }
  }

  /** `--accent-text` names a brand colour, a different one in dark mode. */
  const accentText = (name: string, theme: string, dark: boolean): Color => {
    const brand = new RegExp(`${name}:\\s*var\\((--brand-\\d+)\\)`).exec(block(dark ? ':root.is-dark' : ':root'))?.[1];
    if (!brand) throw new Error(`${name} names no brand colour in ${dark ? 'dark' : 'light'} mode`);
    return token(brand, theme, dark);
  };
  for (const theme of themes) {
    for (const dark of [false, true]) {
      for (const surface of ['--bg', '--surface', '--surface-alt']) {
        it.each(['--accent-text', '--accent-text-hover'])(`%s on ${surface}, ${theme} ${dark ? 'dark' : 'light'}`, (name) => {
          expect(contrast(accentText(name, theme, dark), token(surface, theme, dark))).toBeGreaterThanOrEqual(FLOOR);
        });
      }
    }
  }

  const backgrounds = footerBackgrounds();
  it('reads both footer backgrounds, light and dark', () => {
    expect(backgrounds).toHaveLength(2);
  });

  for (const [name, marker] of [
    ['legal line', 'justify-between gap-3 pt-[22px]'],
    ['"built with" line', 'mt-[22px] flex flex-wrap'],
  ] as const) {
    it(`the footer's ${name}, on both footer backgrounds`, () => {
      const text = footerText(marker);
      for (const background of backgrounds) {
        expect(contrast(text, background)).toBeGreaterThanOrEqual(FLOOR);
      }
    });
  }
});
