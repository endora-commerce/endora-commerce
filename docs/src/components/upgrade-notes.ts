import useDocusaurusContext from '@docusaurus/useDocusaurusContext';

/** What `docusaurus.config.js` read at build time (`upgrade-notes.js`). */
export interface UpgradeNotes {
  /** The last release — `@endora-commerce/platform`'s version on `master`. */
  readonly latest: string;
  /** Every release with an upgrade-notes page, newest first. */
  readonly releases: readonly string[];
}

export function useUpgradeNotes(): UpgradeNotes {
  const { customFields } = useDocusaurusContext().siteConfig;
  return {
    latest: customFields?.['latestRelease'] as string,
    releases: customFields?.['releaseUpgradeNotes'] as readonly string[],
  };
}

/** The route of a release's upgrade-notes page; `<Link>` adds the locale's base URL. */
export function releasePagePath(version: string): string {
  return `/upgrading-an-instance/${version}/`;
}

/** The id the release's section had on the single page, kept on the hub for old links. */
export function legacyReleaseAnchor(version: string): string {
  return `after-${version.replaceAll('.', '-')}`;
}
