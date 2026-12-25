import type { AdminRole } from '@endora-commerce/contracts';

/**
 * A role as the interface names it (issue #3214): a role the platform seeds has a translation
 * under its code, as the administrators' and roles' screens show it; any other role reads as its
 * stored name.
 */
export function roleLabel(t: (key: string) => string, role: Pick<AdminRole, 'code' | 'name'>): string {
  const key = `adminRoles.seeded.${role.code}`;
  const label = t(key);
  return label === `core.${key}` ? role.name : label;
}
