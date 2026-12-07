import { describe, expect, it } from 'vitest';
import { SettingDtoSchema, SettingManifestEntrySchema } from '../src/settings.js';

/**
 * A setting may name the owning module's permission codes for reading and for
 * changing it through the generic Settings routes. Both are optional, and an
 * undeclared setting keeps answering to `settings:read` / `settings:write` only.
 */
describe('SettingManifestEntrySchema — readPermission / writePermission', () => {
  const base = {
    code: 'crm.board_card_fields',
    name: 'Board card fields',
    valueType: 'json',
    defaultValue: [],
  } as const;

  it('keeps both declared permission codes', () => {
    const parsed = SettingManifestEntrySchema.parse({
      ...base,
      readPermission: 'crm:read',
      writePermission: 'crm:configure',
    });
    expect(parsed.readPermission).toBe('crm:read');
    expect(parsed.writePermission).toBe('crm:configure');
  });

  it('accepts a setting that declares only a write permission', () => {
    const parsed = SettingManifestEntrySchema.parse({ ...base, writePermission: 'search:write' });
    expect(parsed.readPermission).toBeUndefined();
    expect(parsed.writePermission).toBe('search:write');
  });

  it('leaves both absent when nothing is declared', () => {
    const parsed = SettingManifestEntrySchema.parse(base);
    expect(parsed).not.toHaveProperty('readPermission');
    expect(parsed).not.toHaveProperty('writePermission');
  });

  it('refuses an empty permission code', () => {
    expect(SettingManifestEntrySchema.safeParse({ ...base, readPermission: '' }).success).toBe(false);
    expect(SettingManifestEntrySchema.safeParse({ ...base, writePermission: '' }).success).toBe(false);
  });
});

describe('SettingDtoSchema — missingWritePermission', () => {
  const dto = {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'crm.board_card_fields',
    name: 'Board card fields',
    description: null,
    valueType: 'json',
    ownerModule: 'crm',
    salesChannelCodes: [],
    defaultValue: [],
    globalValue: null,
    valuesByChannel: [],
    version: '2026-12-01T00:00:00.000Z',
  } as const;

  it('carries the permission a read-only row is missing', () => {
    const parsed = SettingDtoSchema.parse({ ...dto, editable: false, missingWritePermission: 'crm:configure' });
    expect(parsed.missingWritePermission).toBe('crm:configure');
  });

  it('stays optional', () => {
    expect(SettingDtoSchema.parse(dto).missingWritePermission).toBeUndefined();
  });
});
