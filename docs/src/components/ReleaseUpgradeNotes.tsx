import Link from '@docusaurus/Link';
import type { ReactNode } from 'react';

import { legacyReleaseAnchor, releasePagePath, useUpgradeNotes } from './upgrade-notes';

/**
 * Every release's upgrade notes, newest first. Each entry carries the id the release's section
 * had when every release was a section of the hub page (`#after-0-113-0`), so a link written
 * then lands on the entry that leads to the release's own page.
 */
export default function ReleaseUpgradeNotes(): ReactNode {
  const { releases } = useUpgradeNotes();
  return (
    <ul>
      {releases.map((version) => (
        <li key={version}>
          <Link id={legacyReleaseAnchor(version)} to={releasePagePath(version)}>
            {version}
          </Link>
        </li>
      ))}
    </ul>
  );
}
