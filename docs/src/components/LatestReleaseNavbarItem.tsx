import Link from '@docusaurus/Link';
import { translate } from '@docusaurus/Translate';
import type { ReactNode } from 'react';

import { releasePagePath, useUpgradeNotes } from './upgrade-notes';

interface LatestReleaseNavbarItemProps {
  /** Set by the theme when the item renders in the mobile sidebar. */
  readonly mobile?: boolean;
}

/** `v<latest release>` in the navbar, linking to that release's upgrade notes. */
export default function LatestReleaseNavbarItem({ mobile = false }: LatestReleaseNavbarItemProps): ReactNode {
  const { latest } = useUpgradeNotes();
  const label = `v${latest}`;
  const link = (
    <Link
      className={mobile ? 'menu__link' : 'navbar__item navbar__link'}
      to={releasePagePath(latest)}
      aria-label={translate(
        {
          id: 'navbar.latestRelease.ariaLabel',
          message: 'Upgrade notes for the latest release, {version}',
          description: 'The accessible name of the navbar link to the latest release upgrade notes',
        },
        { version: label },
      )}
    >
      {label}
    </Link>
  );
  return mobile ? <li className="menu__list-item">{link}</li> : link;
}
