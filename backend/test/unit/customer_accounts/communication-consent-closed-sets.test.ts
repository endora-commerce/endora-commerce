import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closedSets, readContractTree } from '../../../scripts/lib/contract-surface.js';

/**
 * Both source sets of the communication-consent register carry the `@extensible` marker of
 * `specs/conventions/contract-surface.md` from their first release, so a later purpose may add a member
 * without breaking a consumer (`specs/215-product-reviews/contracts/communication-consents.md` §2, T110).
 */
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/\/$/, '');

describe('the closed sets of the communication-consent register', () => {
  const { sets } = closedSets(readContractTree(REPO_ROOT));
  const setNamed = (alias: string) =>
    [...sets.values()].find((set) => set.alias === alias && set.file.endsWith('communication-consents.ts'));

  it.each([
    ['CommunicationConsentSource', ['checkout', 'account']],
    ['CommunicationConsentWithdrawalSource', ['email_link', 'account', 'sender_changed']],
  ])('%s states how a consumer treats a value it does not know', (alias, members) => {
    const set = setNamed(alias);
    expect(set?.members).toEqual(members);
    expect(set?.handling).toBeTruthy();
  });
});
