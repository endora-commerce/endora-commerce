import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function roots(): string[] {
  const fixed = ['admin/src', 'packages/admin-kit/src', 'packages/admin-shell/src'];
  const modulesDir = path.join(repoRoot, 'packages/modules');
  const modules = readdirSync(modulesDir).flatMap((id) =>
    ['src/admin', 'src/admin-ui'].map((sub) => `packages/modules/${id}/${sub}`),
  );
  return [...fixed, ...modules].filter((rel) => existsSync(path.join(repoRoot, rel)));
}

function sources(rel: string): string[] {
  const abs = path.join(repoRoot, rel);
  return readdirSync(abs).flatMap((entry) => {
    const child = `${rel}/${entry}`;
    if (statSync(path.join(abs, entry)).isDirectory()) return entry === 'node_modules' ? [] : sources(child);
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [child] : [];
  });
}

/**
 * Repo-relative paths of every non-test `.ts` / `.tsx` source of the admin SPA,
 * the shell, the kit and every module's `src/admin/` and `src/admin-ui/` — read
 * from the directories, so a module that is off in this deployment is in too.
 */
export function adminSources(): string[] {
  return roots().flatMap(sources);
}
