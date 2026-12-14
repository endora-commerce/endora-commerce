import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * `staff_announcements` — composed by the kernel container. Every area of the
 * module registers its services and routes through the same `ModuleContext`,
 * from this one function (`check:port-dependencies` reads only this file).
 */
export function registerModule(_ctx: ModuleContext): void {
  // Nothing to compose yet.
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and no named class export (D-168).
 */
export const entities = [];
