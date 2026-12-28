import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';

/**
 * Issue #3603 — the palette entries for `/organizations` and its moderation
 * queue are offered to every code that opens the list. The route gate is
 * `requireAdminAny(['customers:read', 'customers:manage'])`, so a role holding
 * only `customers:manage` finds the entry too.
 */
describe('organizations palette actions on the Organizations list', () => {
  it.each([
    ['open-organizations', '/organizations'],
    ['open-moderation-queue', '/organizations/moderation'],
  ])('%s names both codes that open %s', (id, route) => {
    const action = manifest.actions?.find((candidate) => candidate.id === id);
    expect(action?.targetRoute).toBe(route);
    expect(action?.requiredPermission).toEqual(['customers:read', 'customers:manage']);
  });
});
