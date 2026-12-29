import { vi, type Mock } from 'vitest';

/**
 * The stubbed API of the quote request list tests (`rfq-list-fixtures.tsx`), apart from the
 * fixtures because a test file's `vi.mock` factory of the kit's `lib` barrel loads it: it imports
 * nothing of the kit, so loading it cannot wait on the barrel being mocked.
 */
export const api: Record<'get' | 'post' | 'put' | 'patch' | 'delete', Mock> = {
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
};

/** The kit's `lib` barrel with this API and a platform admin. */
export function mockKitLib<T extends object>(actual: T): T {
  return {
    ...actual,
    useAuth: () => ({ me: { role: { code: 'platform_admin' } }, hasPermission: () => true }),
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
}
