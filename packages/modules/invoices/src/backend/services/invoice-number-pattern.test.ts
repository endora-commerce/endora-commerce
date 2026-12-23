import { describe, expect, it } from 'vitest';
import { formatInvoiceNumber } from './invoice-number-generator.js';

const date = new Date('2026-05-04T10:00:00.000Z');

describe('formatInvoiceNumber', () => {
  it('renders the default pattern FV {seq}/{YYYY}', () => {
    expect(formatInvoiceNumber('FV {seq}/{YYYY}', { seq: 26, date, channel: 'B2B' })).toBe('FV 26/2026');
  });

  it('zero-pads with {seq:N}', () => {
    expect(formatInvoiceNumber('INV-{seq:5}', { seq: 7, date, channel: 'B2B' })).toBe('INV-00007');
  });

  it('supports {YY} and {MM} tokens', () => {
    expect(formatInvoiceNumber('{YY}/{MM}/{seq}', { seq: 3, date, channel: 'B2B' })).toBe('26/05/3');
  });

  it('treats non-token text as literal prefix/suffix', () => {
    expect(formatInvoiceNumber('PRE {seq} SUF', { seq: 1, date, channel: 'B2B' })).toBe('PRE 1 SUF');
  });

  it('handles a pattern with no seq token (degenerate but valid)', () => {
    expect(formatInvoiceNumber('{YYYY}', { seq: 9, date, channel: 'B2B' })).toBe('2026');
  });
});

/**
 * Issue #2787 (PR 3) — a debit note is numbered in a series of its own, with
 * its own setting, per channel and year like every other document.
 */
describe('the debit-note series (#2787, PR 3)', () => {
  it('defaults to NK {seq}/{channel}/{YYYY}, as the manifest declares', async () => {
    const { DEFAULT_PATTERNS, PRE_CHANNEL_DEFAULT_PATTERNS } = await import('./invoice-number-generator.js');
    const { invoicesSettingsManifest, INVOICES_SETTING_CODES } = await import('../../manifest.js');
    expect(DEFAULT_PATTERNS.debit_note).toBe('NK {seq}/{channel}/{YYYY}');
    expect(PRE_CHANNEL_DEFAULT_PATTERNS.debit_note).toBe('NK {seq}/{YYYY}');
    expect(INVOICES_SETTING_CODES.NUMBERING_DEBIT_NOTE_PATTERN).toBe('invoices.numbering.debit_note.pattern');
    const setting = invoicesSettingsManifest.settings.find((s) => s.code === 'invoices.numbering.debit_note.pattern');
    expect(setting).toMatchObject({ defaultValue: 'NK {seq}/{channel}/{YYYY}', valueType: 'string', groupCode: 'invoices' });
  });

  it('reads the debit-note setting for a channel', async () => {
    const { createSettingsPatternResolver } = await import('./invoice-number-generator.js');
    const asked: string[] = [];
    const resolver = createSettingsPatternResolver({
      get: async <T,>(code: string): Promise<T> => {
        asked.push(code);
        return 'NK {seq}/X/{YYYY}' as T;
      },
    });
    expect(await resolver.resolvePattern('debit_note', 'channel-1')).toBe('NK {seq}/X/{YYYY}');
    expect(asked).toEqual(['invoices.numbering.debit_note.pattern']);
  });
});
