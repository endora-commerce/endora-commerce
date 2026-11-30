import Link from '@docusaurus/Link';
import { Fragment, type ReactNode } from 'react';

import movedAnchors from './moved-upgrade-anchors.json';
import { releasePagePath } from './upgrade-notes';

/**
 * Keeps alive, on the hub page, every `{#anchor}` id that moved off it when each release's
 * upgrade notes got a page of their own: each id is rendered as a link that carries the old id
 * and leads to the same id on the release's page. Published package CHANGELOGs and outside
 * readers hold links such as `upgrading-an-instance/#mikro-orm-7`.
 *
 * `moved-upgrade-anchors.json` is a frozen record of that one move, newest release first — a
 * release added later has its own page from the start and adds nothing to it.
 */
export default function MovedAnchors(): ReactNode {
  const releases = movedAnchors as Readonly<Record<string, readonly string[]>>;
  return (
    <ul>
      {Object.entries(releases).map(([release, ids]) => (
        <li key={release}>
          <code>{release}</code>:{' '}
          {ids.map((id, index) => (
            <Fragment key={id}>
              {index > 0 ? ', ' : null}
              <Link id={id} to={`${releasePagePath(release)}#${id}`}>
                {id}
              </Link>
            </Fragment>
          ))}
        </li>
      ))}
    </ul>
  );
}
