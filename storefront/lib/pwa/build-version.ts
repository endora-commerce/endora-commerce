import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The version the service worker is registered under (issue #4017): `NEXT_PUBLIC_BUILD_ID` where the
 * deployment set one, else Next's build id.
 *
 * Next writes its build id to `.next/BUILD_ID` at `next build`, and the standalone output and the
 * Docker image carry that file (`.next/standalone/<app>/.next/BUILD_ID`), so every server of one build
 * — every container of one image — answers the same value, and the next build a different one. The
 * server runs from the directory holding `.next` (`next start`; the standalone `server.js` changes
 * into its own directory), which is why the path is relative to it. `v1`, what every worker was keyed
 * by before, where there is no build, as under `next dev`, which registers no worker.
 */
export function storefrontBuildVersion(
  env: Readonly<Record<string, string | undefined>> = process.env,
  readBuildId: () => string = () => readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8'),
): string {
  const configured = env['NEXT_PUBLIC_BUILD_ID']?.trim();
  if (configured) return configured;
  try {
    return readBuildId().trim() || 'v1';
  } catch {
    return 'v1';
  }
}

let cached: string | undefined;

/** {@link storefrontBuildVersion}, read once per server process: the file does not change under it. */
export function buildVersion(): string {
  cached ??= storefrontBuildVersion({ NEXT_PUBLIC_BUILD_ID: process.env['NEXT_PUBLIC_BUILD_ID'] });
  return cached;
}
