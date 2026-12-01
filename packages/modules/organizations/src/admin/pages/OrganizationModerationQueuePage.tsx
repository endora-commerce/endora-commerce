import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { OrganizationsList } from './OrganizationsList.js';

/**
 * The moderation queue (`specs/188-policy-points/` FR-040, FR-042) — the
 * Organizations roster filtered to `pending_verification`, where the *Waiting
 * because* column says why each one waits. The ⌘K action
 * `open-moderation-queue` opens it. The filter stays the operator's to change.
 * Its heading names the queue, so the route is not announced as the roster.
 */
export function OrganizationModerationQueuePage(): ReactNode {
  const t = useTranslation('organizations');
  return <OrganizationsList initialStatus="pending_verification" title={t('moderation.queue.title')} />;
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default OrganizationModerationQueuePage;
