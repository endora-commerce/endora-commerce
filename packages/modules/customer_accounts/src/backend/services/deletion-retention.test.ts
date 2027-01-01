import { describe, expect, it, vi } from 'vitest';
import { CUSTOMER_DELETION_RETENTION_DAYS_SETTING as CODE } from '@endora-commerce/contracts';
import { createDeletionRetentionSettingValidator, deletionRetentionDaysReader } from './deletion-retention.js';

const channels = { getSystemDefault: async () => ({ id: 'channel-1' }) as never };
const answering = (result: unknown) => ({ getMany: vi.fn(async () => new Map([[CODE, result]]) as never) });

describe('the period after which a deleted account is anonymized (issue #3955)', () => {
  it('is the value set for the system-default channel', async () => {
    const settings = answering({ ok: true, value: 730 });
    expect(await deletionRetentionDaysReader(settings, channels)()).toBe(730);
    expect(settings.getMany).toHaveBeenCalledWith([CODE], 'channel-1');
  });

  it.each([
    ['not registered yet', { ok: false, error: 'not_registered' }],
    ['not a number', { ok: true, value: 'soon' }],
  ])('is the default while the setting is %s', async (_state, result) => {
    expect(await deletionRetentionDaysReader(answering(result), channels)()).toBe(365);
  });

  it('fails when the setting cannot be read, so the run does not take the default for a longer period', async () => {
    const settings = { getMany: async () => Promise.reject(new Error('connection lost')) };
    await expect(deletionRetentionDaysReader(settings, channels)()).rejects.toThrow('connection lost');
  });
});

describe('a period an operator saves', () => {
  const save = (proposedValue: unknown) => createDeletionRetentionSettingValidator().validate({ code: CODE, proposedValue } as never);

  it.each([1, 30, 3650])('may be %s days', async (days) => {
    await expect(save(days)).resolves.toBeUndefined();
  });

  it.each([0, -1, 1.5, Number.NaN, '30', null])('may not be %s', async (value) => {
    await expect(save(value)).rejects.toMatchObject({
      statusCode: 422,
      message: 'The period has to be a whole number of days, at least 1.',
    });
  });
});
