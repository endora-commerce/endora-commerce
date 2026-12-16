import { describe, expect, it } from 'vitest';
import { buildFallbackChain } from './label-resolver.js';

interface Row {
  code: string;
  fallbackCode?: string | null;
  isActive: boolean;
  isDefault?: boolean;
  sortOrder?: number;
}

const enUS: Row = { code: 'en-US', isActive: true, isDefault: true, sortOrder: 0 };
const plPL: Row = { code: 'pl-PL', fallbackCode: 'en-US', isActive: true, sortOrder: 1 };
// The ISO 639-1 catalogue seeds every bare code, inactive.
const plCatalogue: Row = { code: 'pl', isActive: false };

describe('buildFallbackChain — bare language codes (issue #1902)', () => {
  it('resolves a bare code to the active language it prefixes, then walks that chain', () => {
    expect(buildFallbackChain('pl', [enUS, plPL])).toEqual(['pl-PL', 'en-US']);
  });

  it('prefers an active prefixed language over the inactive catalogue row of the bare code', () => {
    expect(buildFallbackChain('pl', [enUS, plPL, plCatalogue])).toEqual(['pl-PL', 'en-US']);
  });

  it('keeps the bare code when an active row has exactly that code', () => {
    const plActive: Row = { code: 'pl', isActive: true, fallbackCode: 'en-US' };
    expect(buildFallbackChain('pl', [enUS, plPL, plActive])).toEqual(['pl', 'en-US']);
  });

  it('ignores inactive prefixed languages', () => {
    const plInactive: Row = { ...plPL, isActive: false };
    expect(buildFallbackChain('pl', [enUS, plInactive, plCatalogue])).toEqual(['pl']);
  });

  it('picks the default language first, then by sort order, then by code', () => {
    const deAT: Row = { code: 'de-AT', isActive: true, sortOrder: 0 };
    const deCH: Row = { code: 'de-CH', isActive: true, sortOrder: 0 };
    const deDE: Row = { code: 'de-DE', isActive: true, sortOrder: 5 };
    expect(buildFallbackChain('de', [deDE, deCH, deAT])[0]).toBe('de-AT');
    expect(buildFallbackChain('de', [deCH, { ...deDE, sortOrder: -1 }, deAT])[0]).toBe('de-DE');
    expect(buildFallbackChain('de', [deAT, deCH, { ...deDE, isDefault: true }])[0]).toBe('de-DE');
  });

  it('does not match a code that merely starts with the same letters', () => {
    const plx: Row = { code: 'plx-PL', isActive: true };
    expect(buildFallbackChain('pl', [enUS, plx])).toEqual(['pl']);
  });

  it('leaves a full locale unchanged', () => {
    expect(buildFallbackChain('pl-PL', [enUS, plPL, plCatalogue])).toEqual(['pl-PL', 'en-US']);
    expect(buildFallbackChain('pl-PL', [enUS, { ...plPL, isActive: false }])).toEqual([
      'pl-PL',
      'en-US',
    ]);
  });

  it('leaves a code matching no row and no prefix unchanged', () => {
    expect(buildFallbackChain('xx', [enUS, plPL])).toEqual(['xx']);
    expect(buildFallbackChain('xx-YY', [enUS, plPL])).toEqual(['xx-YY']);
  });
});
