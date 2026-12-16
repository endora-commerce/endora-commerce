/**
 * `specs/208-quote-line-editing/` T038 (FR-026, FR-029; Q-15, N-03) — the write rule of the two
 * line settings, without a database: what a write newly introduces is judged against the
 * catalogue's attributes; what is already stored is accepted on re-save; a write that targets
 * sales channels is refused, because only the all-channels value is read.
 */
import { describe, expect, it } from 'vitest';
import type { AttributeValueType, CatalogAttributeView, SettingWriteValidationInput } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { createLineSettingsValidator } from './line-settings-validator.js';

const COLUMNS = 'quote_requests.line_attribute_columns';
const KIND = 'quote_requests.kind_attribute';

const attribute = (key: string, valueType: AttributeValueType, displayAsSlider = false) =>
  ({ key, valueType, displayAsSlider }) as unknown as CatalogAttributeView;

const ATTRIBUTES = [
  attribute('colour', 'enum'),
  attribute('size', 'select'),
  attribute('features', 'multiselect'),
  attribute('note', 'string'),
];
const validator = createLineSettingsValidator({ listAll: async () => ATTRIBUTES });

const input = (code: string, proposedValue: unknown, over: Partial<SettingWriteValidationInput> = {}): SettingWriteValidationInput => ({
  code,
  ownerModuleId: 'quote_requests',
  proposedValue,
  currentValues: [code === COLUMNS ? [] : ''],
  projection: [],
  targetedChannelIds: [],
  ...over,
});

const refusal = async (promise: Promise<void>) => {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; code: string; details?: unknown };
  }
  throw new Error('expected a refusal');
};

describe('createLineSettingsValidator', () => {
  it('answers for the two line settings of quote_requests', () => {
    expect(validator.contributorModuleId).toBe('quote_requests');
    expect([...validator.codes].sort()).toEqual([KIND, COLUMNS]);
  });

  it('columns: accepts known keys of every type, in any order', async () => {
    await expect(validator.validate(input(COLUMNS, ['note', 'features', 'colour']))).resolves.toBeUndefined();
  });

  it('columns: refuses a newly added unknown key at its position', async () => {
    const error = await refusal(validator.validate(input(COLUMNS, ['colour', 'gone'])));
    expect(error).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(error.details).toEqual([{ path: 'value[1]', issue: expect.any(String) }]);
  });

  it('columns: accepts a stored key that has become unknown, so it stays until removed (Q-15)', async () => {
    const stored = { currentValues: [['colour', 'gone']] };
    await expect(validator.validate(input(COLUMNS, ['gone', 'colour'], stored))).resolves.toBeUndefined();
    await expect(validator.validate(input(COLUMNS, ['colour'], stored))).resolves.toBeUndefined();
  });

  it('kind: accepts a single-select attribute, stored enum or select, and the empty choice', async () => {
    await expect(validator.validate(input(KIND, 'colour'))).resolves.toBeUndefined();
    await expect(validator.validate(input(KIND, 'size'))).resolves.toBeUndefined();
    await expect(validator.validate(input(KIND, ''))).resolves.toBeUndefined();
  });

  it.each(['features', 'note', 'gone'])('kind: refuses %s, which is not a single-select attribute', async (key) => {
    const error = await refusal(validator.validate(input(KIND, key)));
    expect(error).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(error.details).toEqual([{ path: 'value', issue: expect.any(String) }]);
  });

  it('kind: accepts the stored key on re-save even when it is no longer single-select', async () => {
    await expect(validator.validate(input(KIND, 'features', { currentValues: ['features'] }))).resolves.toBeUndefined();
  });

  it.each([COLUMNS, KIND])('%s: refuses any write that targets sales channels (N-03)', async (code) => {
    const error = await refusal(
      validator.validate(input(code, code === COLUMNS ? ['colour'] : 'colour', { targetedChannelIds: ['c1'] })),
    );
    expect(error).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
  });

  it('never reads the catalogue for a write that introduces nothing', async () => {
    let reads = 0;
    const counting = createLineSettingsValidator({
      listAll: async () => {
        reads += 1;
        return ATTRIBUTES;
      },
    });
    await counting.validate(input(COLUMNS, []));
    await counting.validate(input(KIND, ''));
    expect(reads).toBe(0);
  });

  describe('when the attribute registry cannot be read (T-C)', () => {
    it('passes the port’s own refusal through unchanged, e.g. 503 MODULE_DISABLED', async () => {
      const refusal503 = new HttpError(503, 'MODULE_DISABLED', 'catalog is not available.');
      const failing = createLineSettingsValidator({ listAll: async () => Promise.reject(refusal503) });
      await expect(failing.validate(input(COLUMNS, ['colour']))).rejects.toBe(refusal503);
      await expect(failing.validate(input(KIND, 'colour'))).rejects.toBe(refusal503);
    });

    it('lets any other failure propagate as it is — the write is not judged, and nothing is stored', async () => {
      const boom = new Error('connection reset');
      const failing = createLineSettingsValidator({ listAll: async () => Promise.reject(boom) });
      await expect(failing.validate(input(COLUMNS, ['colour']))).rejects.toBe(boom);
    });

    it('needs no registry for a write that introduces nothing, so it still succeeds', async () => {
      const failing = createLineSettingsValidator({ listAll: async () => Promise.reject(new Error('down')) });
      await expect(failing.validate(input(COLUMNS, ['gone'], { currentValues: [['gone']] }))).resolves.toBeUndefined();
      await expect(failing.validate(input(KIND, ''))).resolves.toBeUndefined();
    });
  });
});
