import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';

/**
 * `/returns/corrections-to-issue` — the palette's way to the returns list on its
 * *Correction to issue* filter (issue #3412): a palette `targetRoute` takes no
 * query string.
 */
export function CorrectionsToIssueRedirect(): ReactNode {
  return <Navigate to="/returns?correction=to_issue" replace />;
}

export default CorrectionsToIssueRedirect;
