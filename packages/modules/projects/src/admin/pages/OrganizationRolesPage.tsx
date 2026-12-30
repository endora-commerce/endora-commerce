import type { ReactNode } from 'react';
import { DictionaryScreen } from '../components/DictionaryScreen.js';

/**
 * The Organization roles (`specs/223-project-value-and-parties/` FR-026, FR-027;
 * `contracts/admin-surfaces.md` §2, `/projects/settings/organization-roles`):
 * what an Organization can do in a Project — a label that grants nothing
 * (FR-031). The platform ships none. The route is `projects:configure`.
 */
export function OrganizationRolesPage(): ReactNode {
  return <DictionaryScreen kind="organization-roles" />;
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default OrganizationRolesPage;
