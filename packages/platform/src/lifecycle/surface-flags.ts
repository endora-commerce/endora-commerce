import { z } from 'zod';
import { declaredSurfaceFlags, type SurfaceFlagManifestSource, type SurfaceFlags } from '@endora-commerce/contracts';

/**
 * `specs/209-quote-led-crm/` R-11 — the `surfaceFlags` of `GET /api/v1/admin/module-presence`.
 *
 * The global value of every boolean setting a **present** module declares `surfaceFlag: true`,
 * keyed by code. Declared flags only, booleans only, global values only: the payload goes to every
 * authenticated administrator, and a flag is a display rule (`whenSetting`) — the routes behind a
 * conditioned surface enforce the setting themselves.
 *
 * **Never throws.** A failed presence fetch makes the admin show everything (feature 073's
 * degrade-open), so a broken flag read must not be allowed to fail the route it rides on. A flag
 * that cannot be read is left out, which the admin and the palette read as the flag's declared
 * default, `false` (`surfaceConditionHolds`): a surface conditioned on `equals: false` is shown as
 * before the flag existed, one on `equals: true` stays hidden. The failure is logged with the full
 * error.
 */
export interface SurfaceFlagSources {
  /** The resolved module registry's manifests — every module this deployment composes. */
  readonly manifests: () => readonly SurfaceFlagManifestSource[];
  /** Effective presence: a switched-off module's flags are not published. */
  readonly isPresent: (moduleId: string) => boolean;
  /** A platform-wide read (`settingsReadPort.get(code, null, schema)`). */
  readonly read: (code: string, schema: z.ZodType<boolean>) => Promise<boolean>;
  readonly log: { error(details: Record<string, unknown>, message: string): void };
}

const BooleanSetting = z.boolean();

export async function readSurfaceFlags(sources: SurfaceFlagSources): Promise<SurfaceFlags> {
  let declared: ReadonlyMap<string, string>;
  try {
    declared = declaredSurfaceFlags(sources.manifests());
  } catch (err) {
    sources.log.error({ err }, '[surface-flags] the surface flag declarations could not be read; none is published');
    return {};
  }
  const flags: Record<string, boolean> = {};
  await Promise.all(
    [...declared].map(async ([code, moduleId]) => {
      if (!sources.isPresent(moduleId)) return;
      try {
        flags[code] = await sources.read(code, BooleanSetting);
      } catch (err) {
        sources.log.error(
          { err, code, moduleId },
          `[surface-flags] the surface flag '${code}' could not be read; it is left out, so every surface conditioned on it is judged by its default (false)`,
        );
      }
    }),
  );
  return flags;
}
