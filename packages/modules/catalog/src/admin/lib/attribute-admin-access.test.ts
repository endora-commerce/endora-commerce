import { describe, expect, it } from 'vitest';
import { editorAdminAccess } from './attribute-admin-access.js';

/**
 * Issue #1336 — the level the product editor applies. The read's level, `edit` when an older read
 * has none; a required attribute is editable whatever its level (feature 175 SD-2), so no pointer
 * to a missing required value ever names a field the editor does not show or cannot fill.
 */
describe('editorAdminAccess', () => {
  it.each(['edit', 'read', 'hidden'] as const)('keeps %s on an optional attribute', (adminAccess) => {
    expect(editorAdminAccess({ isRequired: false, adminAccess })).toBe(adminAccess);
  });

  it('answers edit for a read without the level', () => {
    expect(editorAdminAccess({ isRequired: false })).toBe('edit');
  });

  it.each(['read', 'hidden'] as const)('answers edit for a required attribute that arrives %s', (adminAccess) => {
    expect(editorAdminAccess({ isRequired: true, adminAccess })).toBe('edit');
  });
});
