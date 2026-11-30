import type { ReactNode } from 'react';
import { OrganizationsList } from './OrganizationsList.js';

/**
 * The moderation queue (`specs/188-policy-points/` FR-040, FR-042) — the
 * Organizations roster filtered to `pending_verification`, where the *Waiting
 * because* column says why each one waits. The ⌘K action
 * `open-moderation-queue` opens it. The filter stays the operator's to change.
 */
export function OrganizationModerationQueuePage(): ReactNode {
  return <OrganizationsList initialStatus="pending_verification" />;
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default OrganizationModerationQueuePage;
