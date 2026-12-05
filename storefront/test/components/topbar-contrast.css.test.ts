import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2145: the topbar's --ink-900 background flips to #fafafa in dark mode,
 * while literal light foregrounds, opacity and translucent white hairlines do not.
 * Resolve the colours from the rules that paint each element, not a separate list
 * of expected swatches. Browser-computed styles were checked on the dev stack.
 */
const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');
type Color = [number, number, number];

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = new RegExp(`(?:^|[}\\s/])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css)?.[1];
  if (body === undefined) throw new Error(`missing CSS rule: ${selector}`);
  return body;
}

const themes = [...css.matchAll(/:root\[data-theme='([a-z0-9-]+)'\]\s*\{([^}]*)\}/g)].map(
  ([, name, body]) => ({ name: name!, body: body! }),
);

function rgb(hex: string): Color {
  const digits = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!digits) throw new Error(`unsupported CSS colour: ${hex}`);
  return [0, 2, 4].map((n) => parseInt(digits.slice(n, n + 2), 16)) as Color;
}

function blend(foreground: Color, background: Color, alpha: number): Color {
  return foreground.map((v, n) => v * alpha + background[n]! * (1 - alpha)) as Color;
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

function token(name: string, theme: string, dark: boolean): Color {
  const blocks = [rule(':root'), rule(`:root[data-theme='${theme}']`), ...(dark ? [rule(':root.is-dark')] : [])];
  const value = blocks.reduce<string | undefined>((current, block) =>
    new RegExp(`${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(block)?.[1] ?? current, undefined);
  if (!value) throw new Error(`missing ${name} in ${theme}${dark ? ' dark' : ' light'} tokens`);
  return rgb(value);
}

/** Read the last colour utility of a property from a real @apply rule. */
function paint(body: string, property: 'text' | 'bg' | 'border' | 'outline', theme: string, dark: boolean,
  current: Color, inherited?: Color): { color: Color; alpha: number } | undefined {
  const utilities = body.match(/@apply\s+([^;]+);/)?.[1]?.trim().split(/\s+/) ?? [];
  const matches = utilities.filter((part) => new RegExp(`^${property}-(?:\\[#(?:[0-9a-f]{6})\\]|\\[color:var\\(--[\\w-]+\\)\\]|white(?:/\\d+)?|current|inherit|transparent|fg(?:-soft)?|muted|subtle|surface(?:-alt)?|line(?:-strong)?)$`, 'i').test(part));
  const value = matches.at(-1)?.slice(property.length + 1);
  if (value === undefined) return undefined;
  const alpha = Number(/\/(\d+)$/.exec(value)?.[1] ?? 100) / 100;
  const hex = /^\[(#[0-9a-f]{6})\]$/i.exec(value)?.[1];
  const variable = /^\[color:var\((--[\w-]+)\)\]$/.exec(value)?.[1];
  if (hex) return { color: rgb(hex), alpha };
  if (variable) return { color: token(variable, theme, dark), alpha };
  if (value.startsWith('white')) return { color: rgb('#ffffff'), alpha };
  if (value === 'current') return { color: current, alpha };
  if (value === 'inherit') return { color: inherited ?? current, alpha };
  if (value === 'transparent') return { color: current, alpha: 0 };
  const semantic: Record<string, string> = {
    fg: '--ink-900', 'fg-soft': '--ink-700', muted: '--ink-500', subtle: '--ink-400',
    surface: '--surface', 'surface-alt': '--surface-alt', line: '--line', 'line-strong': '--line-strong',
  };
  if (semantic[value]) return { color: token(semantic[value], theme, dark), alpha };
  throw new Error(`unsupported ${property} utility: ${value}`);
}

function opacity(body: string, inherited = 1): number {
  const value = /\bopacity-(\d+)\b/.exec(body)?.[1];
  return value === undefined ? inherited : Number(value) / 100;
}

function expectContrast(label: string, foreground: Color, background: Color, floor: number): void {
  const ratio = contrast(foreground, background);
  // Show every offending surface in one run, rather than hiding the chip and
  // controls behind the strip's first failing assertion.
  expect.soft(ratio, `${label}: ${ratio.toFixed(2)}:1; required ${floor}:1`).toBeGreaterThanOrEqual(floor);
}

describe('topbar theme contrast (issue #2145)', () => {
  it('measures both declared channel themes', () => {
    expect(themes.map(({ name }) => name)).toEqual(expect.arrayContaining(['industria', 'nordic']));
  });

  for (const { name } of themes) for (const dark of [false, true]) {
    const mode = `${name} ${dark ? 'dark' : 'light'}`;
    const color = (selector: string, property: 'text' | 'bg' | 'border' | 'outline', current: Color, inherited?: Color) =>
      paint(rule(selector), property, name, dark, current, inherited);
    const topbar = '.industria-topbar';
    const background = color(topbar, 'bg', rgb('#000000'));
    if (!background) throw new Error(`${mode}: topbar has no background`);
    const surface = background.color;
    const ink = color(topbar, 'text', surface);
    if (!ink) throw new Error(`${mode}: topbar has no text colour`);
    const text = (selector: string, inherited: Color, surfaceColor = surface, extraOpacity = 1,
      floor = 4.5) => {
      const painted = color(selector, 'text', inherited, inherited);
      const foreground = painted?.color ?? inherited;
      expectContrast(`${mode} ${selector} text`, blend(foreground, surfaceColor,
        (painted?.alpha ?? 1) * opacity(rule(selector)) * extraOpacity),
        surfaceColor, floor);
      return foreground;
    };
    const boundary = (selector: string, property: 'bg' | 'border', current: Color, against = surface) => {
      const painted = color(selector, property, current, current);
      if (!painted) throw new Error(`${mode}: ${selector} has no ${property} paint`);
      expectContrast(`${mode} ${selector} ${property}`, blend(painted.color, against,
        painted.alpha * opacity(rule(selector))), against, 3);
    };

    it(`${mode}: text meets 4.5:1 and item icons meet 3:1`, () => {
      expectContrast(`${mode} strip text`, blend(ink.color, surface, ink.alpha * opacity(rule(topbar))), surface, 4.5);
      const item = text('.industria-topbar__item', ink.color);
      // The icon is a non-text indicator, so it has the 3:1 floor.
      text('.industria-topbar__item svg', item, surface, opacity(rule('.industria-topbar__item')), 3);
      const switcher = text('.industria-topbar__switcher', ink.color);
      text('.industria-topbar__switcher label', switcher);
      const linkPaint = color('.industria-topbar a', 'text', switcher, switcher);
      const link = linkPaint?.color ?? switcher;
      expectContrast(`${mode} language link`, blend(link, surface,
        (linkPaint?.alpha ?? 1) * opacity(rule('.industria-topbar a'))), surface, 4.5);
      const currentLink = '.industria-topbar__switcher a[aria-current="page"]';
      const currentPaint = color(currentLink, 'text', link, link);
      expectContrast(`${mode} current language link`, blend(currentPaint?.color ?? link, surface,
        (currentPaint?.alpha ?? linkPaint?.alpha ?? 1) * opacity(rule(currentLink),
          opacity(rule('.industria-topbar a')))), surface, 4.5);
      const chipBg = color('.industria-topbar__chip', 'bg', ink.color);
      const chipSurface = chipBg ? blend(chipBg.color, surface, chipBg.alpha) : surface;
      const chip = text('.industria-topbar__chip', ink.color, chipSurface);
      text('.industria-topbar__chip strong', chip, chipSurface);
      const selectBg = color('.industria-topbar__switcher select', 'bg', switcher);
      const selectSurface = selectBg ? blend(selectBg.color, surface, selectBg.alpha) : surface;
      text('.industria-topbar__switcher select', switcher, selectSurface);
    });

    it(`${mode}: separators and control boundaries meet 3:1`, () => {
      // The strip's bottom border sits against the header, not its own fill.
      const header = color('.industria-header', 'bg', ink.color);
      if (!header) throw new Error(`${mode}: header has no background`);
      boundary(topbar, 'border', ink.color, header.color);
      boundary('.industria-topbar__sep', 'bg', ink.color);
      const switcher = color('.industria-topbar__switcher', 'text', ink.color)?.color ?? ink.color;
      boundary('.industria-topbar__switcher li + li::before', 'bg', switcher);
      boundary('.industria-topbar__chip', 'border', ink.color);
      boundary('.industria-topbar__switcher select', 'border', switcher);
    });

    it(`${mode}: keyboard focus indicators meet 3:1`, () => {
      const linkFocus = '.industria-topbar__switcher a:focus-visible';
      const linkInk = color('.industria-topbar__switcher', 'text', ink.color)?.color ?? ink.color;
      const outline = color(linkFocus, 'outline', linkInk);
      if (!outline) throw new Error(`${mode}: language link has no focus outline`);
      expectContrast(`${mode} language link focus`, blend(outline.color, surface,
        outline.alpha * opacity(rule(linkFocus), opacity(rule('.industria-topbar a')))), surface, 3);

      // The closed native select uses the shared focus rule rather than the link outline.
      const selectFocus = rule('select:focus-visible');
      const borderToken = /border-color:\s*var\((--[\w-]+)\)/.exec(selectFocus)?.[1];
      if (!borderToken) throw new Error(`${mode}: select has no token-backed focus border`);
      expectContrast(`${mode} select focus`, token(borderToken, name, dark), surface, 3);
      // The shared select rule disables the outline and uses a translucent
      // fixed-blue shadow. The topbar needs a solid, theme-backed focus ring.
      const selectRing = rule('.industria-topbar__switcher select:focus-visible');
      expect(selectRing).toMatch(/outline:\s*2px solid var\(--brand-600\)/);
      expect(selectRing).toMatch(/box-shadow:\s*none/);
      expectContrast(`${mode} select focus ring`, token('--brand-600', name, dark), surface, 3);
    });
  }

  it('leaves the OS-native option popup on its intentionally fixed light surface', () => {
    expect(rule('.industria-topbar__switcher select option')).toMatch(/\bbg-white\s+text-\[#18181b\]/);
  });
});
