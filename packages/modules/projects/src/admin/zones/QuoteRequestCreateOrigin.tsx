import { useEffect, useState, type ReactNode } from 'react';
import { ClipboardList } from 'lucide-react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { projectsApi } from '../api.js';
import { PROJECT_ORIGIN_TYPE } from '../lib/quote-request-origin.js';

type State = { phase: 'none' } | { phase: 'ready'; number: string; title: string };

/**
 * `projects`' contribution to `quote_request.create.origin`: the Project a quote
 * request being created from it will be linked to, by number and title, so the
 * representative sees it before saving (`newQuoteRequestHref` opened the screen).
 *
 * The link itself is made after the create, by this module's subscriber, and
 * only when the request's branch is one of the Project's Organizations — so the
 * line says that condition rather than promising the link.
 *
 * An origin of another type is not this module's and reads nothing. A Project
 * that cannot be read — refused, gone, or a failure — is not said: a line that
 * cannot name the Project adds nothing the representative can act on.
 */
export function QuoteRequestCreateOrigin({ originType, originId }: AdminZoneProps<'quote_request.create.origin'>): ReactNode {
  const t = useTranslation('projects');
  const ours = originType === PROJECT_ORIGIN_TYPE;
  const [state, setState] = useState<State>({ phase: 'none' });

  useEffect(() => {
    if (!ours) return undefined;
    let alive = true;
    setState({ phase: 'none' });
    projectsApi
      .getProject(originId)
      .then((project) => {
        if (alive) setState({ phase: 'ready', number: project.number, title: project.title });
      })
      .catch(() => {
        if (alive) setState({ phase: 'none' });
      });
    return (): void => {
      alive = false;
    };
  }, [ours, originId]);

  if (state.phase !== 'ready') return null;
  return (
    <Alert>
      <ClipboardList aria-hidden="true" className="size-4" />
      <AlertDescription className="[overflow-wrap:anywhere]">
        {t('createOrigin.quoteRequest', { number: state.number, title: state.title })}
      </AlertDescription>
    </Alert>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default QuoteRequestCreateOrigin;
