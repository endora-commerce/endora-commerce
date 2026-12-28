import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `scripts/lib/storefront-stack.sh` boots the standalone server the storefront
 * image boots, so `conformance:storefront` and `perf:storefront` measure what a
 * deployment serves (issue #2780).
 *
 * The bind address is part of that. Next's standalone router resolves a
 * middleware rewrite against the address the server was started on, while the
 * middleware builds its URLs on `localhost`; started on `127.0.0.1`, every
 * language-prefixed page's rewrite reads as another origin and the page answers
 * `307` to itself. The image starts on `0.0.0.0`, which does not.
 */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(`${repoRoot}${path}`, 'utf8');

function hostnameOfDockerfile(dockerfile: string): string | null {
  const match = /^ENV\b.*\bHOSTNAME=(\S+)/m.exec(dockerfile);
  return match?.[1] ?? null;
}

function hostnamesOfStack(script: string): string[] {
  return [...script.matchAll(/^\s*HOSTNAME=(\S+)\s*\\?$/gm)].map((match) => match[1] as string);
}

describe('storefront stack boot', () => {
  it('starts the standalone server on the bind address the storefront image uses', () => {
    const image = hostnameOfDockerfile(read('storefront/Dockerfile'));
    expect(image).not.toBeNull();
    const stack = hostnamesOfStack(read('scripts/lib/storefront-stack.sh'));
    expect(stack).toHaveLength(1);
    expect(stack[0]).toBe(image);
  });

  it('gives the backend the address of the storefront it starts, so that the channel advertises a sitemap (issue #3429)', () => {
    const boot = /^storefront_stack_boot_backend\(\) \{$([\s\S]*?)^\}$/m.exec(read('scripts/lib/storefront-stack.sh'));
    expect(boot?.[1]).toContain("STOREFRONT_BASE_URL='$STOREFRONT_URL'");
  });
});
