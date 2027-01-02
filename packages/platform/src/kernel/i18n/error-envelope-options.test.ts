import { describe, expect, it } from 'vitest';
import { composeErrorEnvelopeOptions } from './error-envelope-options.js';

/**
 * Issue #3998 — a refusal names a module the way the Modules screen does, and that screen falls back to
 * the manifest's `name` when no bundle names the module (an overlay module that ships no translations).
 * Both composition roots hand the envelope that fallback through this one assembly.
 */
describe('composeErrorEnvelopeOptions — the module names a refusal falls back to', () => {
  const inputs = {
    errorTranslationTargets: {},
    adminUserReadPort: () => ({ findById: async () => null }) as never,
    translate: () => ({ translate: async (moduleId: string, key: string) => `${moduleId}.${key}` }) as never,
  };

  it("takes each resolved manifest's name, by its id", () => {
    const options = composeErrorEnvelopeOptions({
      ...inputs,
      moduleManifests: [
        { manifest: { id: 'inventory', name: 'Inventory' } },
        { manifest: { id: 'acme_returns', name: 'Acme returns' } },
      ],
    });
    expect(options.moduleNames).toEqual(
      new Map([
        ['inventory', 'Inventory'],
        ['acme_returns', 'Acme returns'],
      ]),
    );
  });

  it('gives no fallback when the composition supplies no manifests', () => {
    expect(composeErrorEnvelopeOptions(inputs).moduleNames).toBeUndefined();
  });
});
