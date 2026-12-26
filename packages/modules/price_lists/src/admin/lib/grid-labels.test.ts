import { describe, expect, it } from 'vitest';
import { lineNotice } from './grid-labels.js';

const t = (key: string, params?: Record<string, unknown>): string => (params ? `${key}(${Object.values(params).join(',')})` : key);

describe('lineNotice', () => {
  it('says nothing about a line that prices', () => {
    expect(lineNotice(t, { inactiveReason: null, targetDeleted: false })).toBeNull();
  });

  it('gives the reason of a line that prices nothing', () => {
    expect(lineNotice(t, { inactiveReason: 'target_deleted', targetDeleted: true })).toBe('grid.line.inactive(grid.inactive.target_deleted)');
  });

  it('does not call a deleted category’s line inactive: it still prices (#3325)', () => {
    expect(lineNotice(t, { inactiveReason: null, targetDeleted: true })).toBe('grid.line.categoryDeleted');
  });

  it('a deleted category’s line on an attribute that prices nothing is inactive for the attribute', () => {
    expect(lineNotice(t, { inactiveReason: 'attribute_deleted', targetDeleted: true })).toBe('grid.line.inactive(grid.inactive.attribute_deleted)');
  });
});
