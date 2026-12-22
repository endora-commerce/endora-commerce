import { describe, expect, it } from 'vitest';
import type { SettingWriteValidationInput } from '@endora-commerce/contracts';
import { createCaseSensitivityValidator, type CaseVariantGroup } from './case-sensitivity-validator.js';

/**
 * Owner ruling OD-2 (2026-12-17): turning `url_redirects.case_sensitive` off on a channel is
 * refused while rules in force there differ only in case, and the refusal lists them.
 */

const A = '21300000-0000-4000-8000-0000000000a1';
const B = '21300000-0000-4000-8000-0000000000b1';

const GROUP: CaseVariantGroup = {
  salesChannelId: A,
  languageCode: null,
  matchType: 'exact',
  sourcePathFolded: '/foo',
  rules: [
    { id: 'upper', sourcePath: '/Foo' },
    { id: 'lower', sourcePath: '/foo' },
  ],
};

function input(values: Record<string, boolean>, targeted: string[]): SettingWriteValidationInput {
  return {
    code: 'url_redirects.case_sensitive',
    ownerModuleId: 'url_redirects',
    proposedValue: values[targeted[0] ?? A] ?? false,
    projection: Object.entries(values).map(([salesChannelId, value]) => ({
      salesChannelId,
      salesChannelCode: salesChannelId === A ? 'a' : 'b',
      salesChannelName: salesChannelId === A ? 'A' : 'B',
      value,
    })),
    targetedChannelIds: targeted,
  };
}

describe('url_redirects.case_sensitive write validator (owner ruling OD-2)', () => {
  const validator = createCaseSensitivityValidator({
    variantGroups: async (channelId) => (channelId === A ? [GROUP] : []),
  });

  it('answers for the case-sensitivity setting only', () => {
    expect(validator.contributorModuleId).toBe('url_redirects');
    expect(validator.codes).toEqual(['url_redirects.case_sensitive']);
  });

  it('refuses turning case sensitivity off on a channel holding case variants, and lists them', async () => {
    await expect(validator.validate(input({ [A]: false, [B]: true }, [A]))).rejects.toMatchObject({
      statusCode: 422,
      code: 'URL_REDIRECT_CASE_VARIANTS_EXIST',
      details: { settingCode: 'url_redirects.case_sensitive', salesChannelIds: [A], groups: [GROUP] },
    });
  });

  it('lets it be turned on, or off where no variants exist', async () => {
    await expect(validator.validate(input({ [A]: true, [B]: false }, [A]))).resolves.toBeUndefined();
    await expect(validator.validate(input({ [A]: true, [B]: false }, [B]))).resolves.toBeUndefined();
  });

  it('opts in to running inside the settings write\'s transaction (review of #2726, finding 2)', () => {
    expect(createCaseSensitivityValidator({ variantGroups: async () => [] }).transactional).toBe(true);
  });

  it('takes the rules\' lock on the write\'s own transaction before reading the variants (213 T136, review N6)', async () => {
    const calls: string[] = [];
    const tx = { marker: 'settings write transaction' };
    const locking = createCaseSensitivityValidator({
      lockRules: async (em) => {
        calls.push(em === tx ? 'lock:tx' : 'lock:other');
      },
      variantGroups: async (channelId, em) => {
        calls.push(em === tx ? `read:${channelId}:tx` : `read:${channelId}:own`);
        return [];
      },
    });
    await locking.validate({ ...input({ [A]: false, [B]: false }, []), em: tx });
    expect(calls).toEqual(['lock:tx', `read:${A}:tx`, `read:${B}:tx`]);
    // Turning it on takes nothing away: no lock, no read.
    calls.length = 0;
    await locking.validate({ ...input({ [A]: true, [B]: true }, []), em: tx });
    expect(calls).toEqual([]);
    // Without a transaction there is nothing to hold a lock on: the reads run on their own.
    await locking.validate(input({ [A]: false }, [A]));
    expect(calls).toEqual([`read:${A}:own`]);
  });

  it('checks every channel a platform-wide write turns off', async () => {
    await expect(validator.validate(input({ [A]: false, [B]: false }, []))).rejects.toMatchObject({
      code: 'URL_REDIRECT_CASE_VARIANTS_EXIST',
    });
  });
});
