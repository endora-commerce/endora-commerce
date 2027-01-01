import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { readSurfaceFlags, type SurfaceFlagSources } from './surface-flags.js';

/**
 * `specs/209-quote-led-crm/` R-11 — the `surfaceFlags` of the presence payload: the global value
 * of every boolean setting a **present** module declares `surfaceFlag: true`, and nothing else.
 * A read that fails leaves its flag out (the admin hides what is conditioned on it) and is logged
 * with the full error; it never fails the presence route.
 */
const manifests = [
  {
    id: 'crm',
    settings: {
      settings: [
        { code: 'crm.quote_led_mode', valueType: 'boolean' as const, surfaceFlag: true },
        { code: 'crm.auto_create_from_quote_requests', valueType: 'boolean' as const },
      ],
    },
  },
  {
    id: 'absent_module',
    settings: { settings: [{ code: 'absent_module.flag', valueType: 'boolean' as const, surfaceFlag: true }] },
  },
  { id: 'bare' },
];

function sources(overrides: Partial<SurfaceFlagSources> = {}): SurfaceFlagSources & {
  readonly log: { error: ReturnType<typeof vi.fn> };
} {
  const log = { error: vi.fn() };
  return {
    manifests: () => manifests,
    isPresent: (id) => id !== 'absent_module',
    read: async (code, schema) => schema.parse(code === 'crm.quote_led_mode'),
    log,
    ...overrides,
  } as SurfaceFlagSources & { readonly log: { error: ReturnType<typeof vi.fn> } };
}

describe('readSurfaceFlags', () => {
  it('answers the declared flags of present modules, with their global values', async () => {
    await expect(readSurfaceFlags(sources())).resolves.toEqual({ 'crm.quote_led_mode': true });
  });

  it('reads each declared flag through the boolean schema, platform-wide', async () => {
    const read = vi.fn(async (_code: string, schema: z.ZodType<boolean>) => schema.parse(false));
    await expect(readSurfaceFlags(sources({ read }))).resolves.toEqual({ 'crm.quote_led_mode': false });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe('crm.quote_led_mode');
  });

  it('answers an empty record when no module declares a flag (off state: nothing changes)', async () => {
    await expect(readSurfaceFlags(sources({ manifests: () => [{ id: 'bare' }] }))).resolves.toEqual({});
  });

  it('leaves a flag out when its read fails, and logs the full error', async () => {
    const failure = new Error('relation "settings" does not exist');
    const subject = sources({
      read: async () => {
        throw failure;
      },
    });
    await expect(readSurfaceFlags(subject)).resolves.toEqual({});
    expect(subject.log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: failure, code: 'crm.quote_led_mode', moduleId: 'crm' }),
      expect.any(String),
    );
  });

  it('answers an empty record when the declarations cannot be read, and logs it', async () => {
    const failure = new Error('registry unavailable');
    const subject = sources({
      manifests: () => {
        throw failure;
      },
    });
    await expect(readSurfaceFlags(subject)).resolves.toEqual({});
    expect(subject.log.error).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), expect.any(String));
  });
});
