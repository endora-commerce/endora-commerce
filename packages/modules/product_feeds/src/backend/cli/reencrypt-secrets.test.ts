import { describe, expect, it, vi } from 'vitest';
import type { ModuleCliCommandContext, SecretReencryptionCommandPort } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { reencryptSecrets } from './reencrypt-secrets.js';

describe('product_feeds reencrypt-secrets', () => {
  it('runs `settings reencrypt-secrets` with the same arguments, says so, and answers its exit code', async () => {
    const run = vi.fn<SecretReencryptionCommandPort['run']>(async ({ out }) => {
      out('the report');
      return 1;
    });
    const out: string[] = [];
    const err: string[] = [];
    const code = await reencryptSecrets({
      ctx: { cradle: () => ({ secretReencryptionCommand: { run } }) } as unknown as ModuleContext,
      argv: ['--dry-run'],
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    } satisfies ModuleCliCommandContext<ModuleContext>);

    expect(code).toBe(1);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ argv: ['--dry-run'] }));
    expect(out).toEqual(['the report']);
    expect(err.join('\n')).toContain('settings reencrypt-secrets');
  });
});
