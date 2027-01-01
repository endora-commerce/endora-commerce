import type { ReactNode } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';
import type { AdminPaymentMethod } from '../api/payment-methods-client.js';

/**
 * Admin payment-method renderer registry (feature 034, FR-016/FR-017).
 *
 * An adapter may register a custom renderer for how its method appears in the
 * admin list (keyed by the adapter's `renderers.admin`). When none is
 * registered, the platform default renderer is used — so every method always
 * renders in the admin surface.
 */
export type AdminPaymentMethodRenderer = (method: AdminPaymentMethod) => ReactNode;

/**
 * The method's name in the admin's language (issue #2602): the language's own name, the
 * stored `default` name, English, any name, then the code. A component, because the
 * renderer is called as a plain function and a hook needs a component of its own.
 */
function MethodName({ name, code }: { name: Record<string, string>; code: string }): ReactNode {
  const adminName = useAdminName();
  return adminName(name, code, name['default']);
}

export const DefaultAdminPaymentMethodRenderer: AdminPaymentMethodRenderer = (method) => (
  <span>
    <MethodName name={method.name} code={method.code} /> <code className="font-mono text-xs">({method.adapter})</code>
  </span>
);

const registry = new Map<string, AdminPaymentMethodRenderer>();

export function registerAdminPaymentMethodRenderer(
  key: string,
  renderer: AdminPaymentMethodRenderer,
): void {
  registry.set(key, renderer);
}

export function resolveAdminPaymentMethodRenderer(
  rendererKey: string | null,
): AdminPaymentMethodRenderer {
  if (rendererKey) {
    const found = registry.get(rendererKey);
    if (found) return found;
  }
  return DefaultAdminPaymentMethodRenderer;
}
