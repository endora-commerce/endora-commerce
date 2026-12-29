import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BACKEND = fileURLToPath(new URL('..', import.meta.url));

/**
 * `specs/215-product-reviews/contracts/consent-proofs.md` §1: a proof can neither send an e-mail nor be
 * withdrawn, because nothing that does so reads the archive. A file added here must do neither.
 */
describe('who touches the proof archive', () => {
  it('only the archiving, the search, the expiry, the re-encryption and the registration of the entity', () => {
    const sources = readdirSync(BACKEND, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => {
        const text = readFileSync(join(BACKEND, file), 'utf8');
        return text.includes('CustomerCommunicationConsentProof') || text.includes('customer_communication_consent_proofs"');
      })
      .map((file) => relative(BACKEND, join(BACKEND, file)).replaceAll('\\', '/'))
      .sort();
    expect(sources).toEqual([
      'commands/consent-proof.commands.ts',
      'entities/customer-communication-consent-proof.entity.ts',
      'index.ts',
      'services/consent-proof-archive.ts',
      'services/consent-proof-reencryption.ts',
      'services/consent-proof-service.ts',
    ]);
  });
});
