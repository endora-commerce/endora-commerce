import { describe, expect, it } from 'vitest';
import { manifest } from './manifest.js';

/**
 * Issue #3603 — both palette entries open read-only screens: every `GET` under
 * `/api/v1/admin/dictionary/*`, the orphan report included, accepts
 * `dictionary.read` beside `dictionary.write`, and the sidebar offers both
 * screens to either code. A reader therefore finds them in the palette too.
 */
describe('dictionaries palette actions', () => {
  it.each(['open-dictionary', 'open-dictionary-audit'])('%s names dictionary.read and dictionary.write', (id) => {
    const action = manifest.actions?.find((candidate) => candidate.id === id);
    expect(action).toBeDefined();
    expect(action?.requiredPermission).toEqual(['dictionary.read', 'dictionary.write']);
  });
});
