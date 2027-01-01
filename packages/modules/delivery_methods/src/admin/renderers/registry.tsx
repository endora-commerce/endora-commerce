import type { ReactNode } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';
import type { AdminDeliveryMethod } from '../api/delivery-methods-client.js';

/**
 * Admin shipping-method renderer registry (feature 035, FR-016/FR-017).
 *
 * An adapter may register a custom renderer for how its method appears in the
 * admin list (keyed by the adapter's `renderers.admin`). When none is
 * registered, the platform default renderer is used — so every method always
 * renders in the admin surface.
 */
export type AdminDeliveryMethodRenderer = (method: AdminDeliveryMethod) => ReactNode;

/**
 * The method's name in the admin's language (issue #2602): the language's own name, the
 * stored `default` name, English, any name, then the code. A component, because the
 * renderer is called as a plain function and a hook needs a component of its own.
 */
function MethodName({ name, code }: { name: Record<string, string>; code: string }): ReactNode {
  const adminName = useAdminName();
  return adminName(name, code, name['default']);
}

export const DefaultAdminDeliveryMethodRenderer: AdminDeliveryMethodRenderer = (method) => (
  <span>
    <MethodName name={method.name} code={method.code} /> <code className="font-mono text-xs">({method.adapter})</code>
  </span>
);

const registry = new Map<string, AdminDeliveryMethodRenderer>();

export function registerAdminDeliveryMethodRenderer(
  key: string,
  renderer: AdminDeliveryMethodRenderer,
): void {
  registry.set(key, renderer);
}

export function resolveAdminDeliveryMethodRenderer(
  rendererKey: string | null,
): AdminDeliveryMethodRenderer {
  if (rendererKey) {
    const found = registry.get(rendererKey);
    if (found) return found;
  }
  return DefaultAdminDeliveryMethodRenderer;
}
