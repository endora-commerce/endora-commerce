import Link from '@docusaurus/Link';
import type { ReactNode } from 'react';

import { releasePagePath, useUpgradeNotes } from './upgrade-notes';

/** The last release's version, linking to its upgrade notes. */
export default function LatestRelease(): ReactNode {
  const { latest } = useUpgradeNotes();
  return <Link to={releasePagePath(latest)}>{latest}</Link>;
}
