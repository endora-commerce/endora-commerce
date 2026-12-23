import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Alert } from '@endora-commerce/admin-kit/ui';

/**
 * Issue #2911 — a coloured alert's text is at least 4.5:1 on its own background (WCAG 2.2 AA).
 * Both come from the theme as opaque colours, so the page behind the alert cannot change that.
 */
const THEME = readFileSync(resolve(__dirname, '../../../packages/admin-kit/theme.css'), 'utf8');

const token = (name: string): string => {
  const value = new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, 'i').exec(THEME)?.[1];
  if (!value) throw new Error(`${name} is not an opaque hex colour in theme.css`);
  return value;
};

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

describe('coloured alerts', () => {
  it.each(['destructive', 'success', 'warning'] as const)('%s: the text is readable on its background', (variant) => {
    const classes = /class="([^"]*)"/.exec(renderToStaticMarkup(<Alert variant={variant}>text</Alert>))![1]!.split(' ');
    const colour = (utility: 'text' | 'bg'): string => {
      const name = classes.map((c) => new RegExp(`^${utility}-\\[var\\((--[\\w-]+)\\)\\]$`).exec(c)?.[1]).find(Boolean);
      expect(name, `${utility}- colour of ${variant}`).toBeDefined();
      return token(name!);
    };
    expect(contrast(colour('text'), colour('bg'))).toBeGreaterThanOrEqual(4.5);
  });
});
