// @ts-check
// The release upgrade notes, derived rather than listed.
//
// Each release has one page, `docs/upgrading-an-instance/<version>.md`, and nothing else names
// the set: the sidebar, the list on the hub page and the navbar's latest-release link are all
// built from the files on disk, newest first, so adding a release's page is the whole of
// publishing it. The latest release is the version `@endora-commerce/platform` carries on
// `master`, which the release pull request bumps — the same pull request that adds the page.

const { readdirSync } = require('node:fs');
const { join } = require('node:path');

/** Where the per-release pages live, relative to the docs content root. */
const RELEASE_NOTES_DIR = 'upgrading-an-instance';

const RELEASE_PAGE = /^(\d+)\.(\d+)\.(\d+)\.md$/;

/**
 * Compares two `major.minor.patch` versions, newest first.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function newestFirst(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return (pb[i] ?? 0) - (pa[i] ?? 0);
  }
  return 0;
}

/**
 * Every release that has an upgrade-notes page, newest first.
 *
 * @returns {string[]}
 */
function releaseUpgradeNotes() {
  return readdirSync(join(__dirname, 'docs', RELEASE_NOTES_DIR))
    .filter((file) => RELEASE_PAGE.test(file))
    .map((file) => file.slice(0, -'.md'.length))
    .sort(newestFirst);
}

/**
 * The last release: the version of `@endora-commerce/platform` in this tree. Refuses a version
 * with no upgrade-notes page, so a release cannot publish a navbar link to a page it lacks.
 *
 * @param {readonly string[]} pages
 * @returns {string}
 */
function latestRelease(pages) {
  const version = require('../packages/platform/package.json').version;
  if (!pages.includes(version)) {
    throw new Error(
      `[upgrade-notes] @endora-commerce/platform is at ${version}, and ` +
        `docs/docs/${RELEASE_NOTES_DIR}/${version}.md does not exist. The release pull request ` +
        'adds that page (and its Polish translation) — see "Release upgrade notes" in ' +
        `docs/docs/${RELEASE_NOTES_DIR}.md.`,
    );
  }
  return version;
}

/**
 * The sidebar doc ids of the release pages, newest first.
 *
 * @returns {string[]}
 */
function releaseUpgradeNoteDocIds() {
  return releaseUpgradeNotes().map((version) => `${RELEASE_NOTES_DIR}/${version}`);
}

module.exports = {
  RELEASE_NOTES_DIR,
  newestFirst,
  releaseUpgradeNotes,
  releaseUpgradeNoteDocIds,
  latestRelease,
};
