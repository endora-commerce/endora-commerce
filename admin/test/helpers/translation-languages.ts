import { vi } from 'vitest';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Answers the enabled translation languages (`GET /api/v1/admin/i18n/languages`)
 * with `codes`, and leaves every other read to the client. Undone by
 * `vi.restoreAllMocks`. Returns the spy, to count the reads.
 */
export function stubTranslationLanguages(codes: readonly string[] = ['en', 'pl']): { reads: () => number } {
  const actual = apiClient.get.bind(apiClient);
  let reads = 0;
  vi.spyOn(apiClient, 'get').mockImplementation(((path: string, ...rest: unknown[]) => {
    if (path !== '/api/v1/admin/i18n/languages') return (actual as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    reads += 1;
    return Promise.resolve({ data: codes.map((code) => ({ code, nativeLabel: code })) });
  }) as typeof apiClient.get);
  return { reads: () => reads };
}
