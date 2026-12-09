import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerBlogAdminRoutes } from './routes.admin.js';

/**
 * The blog's admin routes are always guarded: without the `requireAdmin`
 * factory the routes are not registered at all, rather than registered open.
 */

type Deps = Parameters<typeof registerBlogAdminRoutes>[1];

const services = {
  postService: {},
  categoryService: {},
  tagService: {},
  urlPrefixService: {},
  urlKeyService: {},
  authors: {},
} as unknown as Omit<Deps, 'requireAdmin'>;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('blog admin routes — the admin guard is required', () => {
  it('refuses to register the routes without a requireAdmin factory', async () => {
    app = Fastify();
    await expect(registerBlogAdminRoutes(app, services as Deps)).rejects.toThrow(/requireAdmin/);
  });

  it('gates every route on blog.read or blog.write', async () => {
    app = Fastify();
    const asked = new Set<string>();
    const requireAdmin: RequireAdminFactory = (permission) => {
      asked.add(permission ?? '(session)');
      return async () => {};
    };
    await registerBlogAdminRoutes(app, { ...services, requireAdmin } as Deps);
    expect([...asked].sort()).toEqual(['blog.read', 'blog.write']);
  });
});
