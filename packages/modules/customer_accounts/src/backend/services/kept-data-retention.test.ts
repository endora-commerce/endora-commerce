import { describe, expect, it, vi } from 'vitest';
import { KEPT_DATA_RETENTION_YEARS_SETTING as CODE } from '@endora-commerce/contracts';
import { createKeptDataRetentionPort, createKeptDataRetentionValidator } from './kept-data-retention.js';

const channels = { getSystemDefault: async () => ({ id: 'channel-1' }) as never };
const answering = (result: unknown) => ({ getMany: vi.fn(async () => new Map([[CODE, result]]) as never) });

describe('the retention of data kept after an anonymization (issue #3938)', () => {
  it('is the value set for the system-default channel', async () => {
    const settings = answering({ ok: true, value: 3 });
    expect(await createKeptDataRetentionPort(settings, channels).years()).toBe(3);
    expect(settings.getMany).toHaveBeenCalledWith([CODE], 'channel-1');
  });

  it.each([
    ['not registered', { ok: false, error: 'not_registered' }],
    ['zero', { ok: true, value: 0 }],
    ['not a whole number', { ok: true, value: 1.5 }],
    ['text', { ok: true, value: 'six' }],
  ])('has no answer while the setting is %s', async (_state, result) => {
    await expect(createKeptDataRetentionPort(answering(result), channels).years()).rejects.toThrow(CODE);
  });

  const write = (proposedValue: unknown) =>
    createKeptDataRetentionValidator().validate({
      code: CODE,
      ownerModuleId: 'customer_accounts',
      proposedValue,
      projection: [],
      targetedChannelIds: [],
    });

  it.each([1, 6, 10])('can be saved as %s', async (value) => {
    await expect(write(value)).resolves.toBeUndefined();
  });

  it.each([0, -1, 11, 2.5, Number.NaN, '6', null])('cannot be saved as %s', async (value) => {
    await expect(write(value)).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
  });
});
