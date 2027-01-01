/**
 * Sanctioned contract breaks — ruling D-293.7, the one exception to the
 * deprecation release (`specs/conventions/contract-surface.md` § *Sanctioned
 * breaks*; design record `specs/186-aggregate-ports/contracts/release-intent-contract-surface.md` §5).
 *
 * A stable entry of the contract surface is removed or changed incompatibly only
 * in a release **after** one that shipped it `@deprecated` (D-293.3). A break that
 * cannot wait a release — a security fix, a forced dependency change — ships
 * without the deprecation release when, in the same merge request, the owner has
 * ruled it (`D-nnn`), the upgrade notes of the release that carries it announce it
 * under an explicit `{#anchor}` in English **and** Polish, and an entry here,
 * keyed by the contract-surface entry id (`port:organizationWritePort#create`),
 * licenses exactly one finding kind for that id against exactly one base release.
 * `check:release-intent --since` reads it.
 *
 * **Two-way, in both directions the estate's other ledgers are:**
 *
 *   * an entry whose base is the run's base and that matches no finding of its
 *     kind on its id is `stale-contract-break` — the break was reverted, or the id
 *     or the kind is wrong;
 *   * an entry whose upgrade-note section is missing in either language, or does
 *     not name the entry's symbol and the D-number, is `contract-break-unannounced`.
 *
 * **The spent rule.** An entry whose `base` is an *older* release than the run's
 * base has shipped: both sides of the comparison now agree, so it licenses
 * nothing and is printed as `spent=`. It fails only on a branch the D-212
 * classification calls `release` (`spent-contract-break`), so the **next release
 * pull request** deletes it — not whichever unrelated pull request happens to be
 * first after the tag, which is structurally the one that cannot see it go stale
 * (`AGENTS.md` § *The traps that make a green result meaningless*).
 *
 * There is no other escape: no flag, no environment variable, no label. Empty is
 * the state this ledger should be in between rulings, and the release pull request
 * after a ruling's base is where it returns to it.
 */

/** One ruled break of one contract-surface entry against one base release. */
export interface SanctionedContractBreak {
  /** The release the break is measured against — the run's base tag, e.g. `v0.113.0`. */
  readonly base: string;
  /** The one finding kind this entry licenses for its entry id. */
  readonly finding:
    | 'contract-removed-without-deprecation'
    | 'contract-changed-without-deprecation'
    | 'frozen-contract-changed'
    | 'additive-contract-narrowed';
  /** The owner's ruling, `D-nnn`, or one numbered item of it, `D-nnn.n`. */
  readonly ruling: string;
  /** The `{#anchor}` id of the upgrade-note section, present in EN and PL. */
  readonly upgradeNote: string;
  /** Why this cannot wait a release — a sentence somebody can disagree with. */
  readonly why: string;
}

/** Keyed by contract-surface entry id, e.g. `port:organizationWritePort#create`. */
export const SANCTIONED_CONTRACT_BREAKS: Readonly<Record<string, SanctionedContractBreak>> = {
  'port:catalogBulkImportPort#importCategories': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-import-report-warnings',
    why:
      'Feature 214 adds the `url_key_shadows_redirect` warning kind. Under D-307 (breaking changes while adoption ' +
      'is low, until 2027-01-31) the report warnings become the flat `BulkImportWarning` with an `@extensible` ' +
      'kind in this release, so a later kind is compatible, rather than after a deprecation release.',
  },
  'port:catalogBulkImportPort#importProducts': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-import-report-warnings',
    why:
      'Feature 214 adds the `url_key_shadows_redirect` warning kind. Under D-307 (breaking changes while adoption ' +
      'is low, until 2027-01-31) the report warnings become the flat `BulkImportWarning` with an `@extensible` ' +
      'kind in this release, so a later kind is compatible, rather than after a deprecation release.',
  },
  'port:inventoryStockImportPort#importStockLevels': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-import-report-warnings',
    why:
      'Feature 214 adds the `url_key_shadows_redirect` warning kind. Under D-307 (breaking changes while adoption ' +
      'is low, until 2027-01-31) the report warnings become the flat `BulkImportWarning` with an `@extensible` ' +
      'kind in this release, so a later kind is compatible, rather than after a deprecation release.',
  },
  'port:assetReferenceRegistry#findReferences': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:assetReferenceRegistry#findReferencesMany': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:assetsLibraryPort#upload': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:assetsLibraryPort#getAsset': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:assetsLibraryPort#patchAsset': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:assetsLibraryPort#replace': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-asset-reference-kind',
    why:
      'Feature 218 adds the `filter_landing_page_content` kind, so the library refuses to delete a file a landing ' +
      'page embeds. Under D-307 (breaking changes while adoption is low, until 2027-01-31) `AssetReferenceKind` gains ' +
      'it and the `@extensible` marker in this release, rather than after a release that carried the marker alone.',
  },
  'port:defaultPreferencePort#upsert': {
    base: 'v0.116.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-117-0-preference-upsert',
    why:
      '0.116.0 shipped the third parameter `@deprecated` and ignored (issue #2536), but on the parameter: a marker ' +
      'on the method would have told every caller to leave `upsert` itself, so the surface reads the method as not ' +
      'deprecated. A parameter that does nothing would otherwise stay on the port for good.',
  },
  'port:paymentOrderStatusRegistry': {
    base: 'v0.117.0',
    finding: 'frozen-contract-changed',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:paymentOrderStatusRegistry#list': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:paymentOrderStatusRegistry#has': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:paymentOrderStatusRegistry#assertValid': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:shippingOrderStatusRegistry': {
    base: 'v0.117.0',
    finding: 'frozen-contract-changed',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:shippingOrderStatusRegistry#list': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:shippingOrderStatusRegistry#has': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:shippingOrderStatusRegistry#assertValid': {
    base: 'v0.117.0',
    finding: 'contract-removed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: the registry answered the seeded status enum, so a method could not name a status the ' +
      'shop added and could still name one it deleted. Under D-307 (breaking changes while adoption is low, ' +
      'until 2027-01-31) it is removed in this release, with `OrderReadPort.listStatusDefinitions()` in its ' +
      'place, rather than kept a release answering the wrong set.',
  },
  'port:orderCommandPort#addComment': {
    base: 'v0.117.0',
    finding: 'contract-changed-without-deprecation',
    ruling: 'D-307',
    upgradeNote: 'after-0-119-0-order-status-registry',
    why:
      'Issue #3976: an automatic status move that could not be made leaves an internal order note, a second ' +
      '`OrderCommentSystemNote` kind, so the comment `addComment` returns can carry it. Under D-307 ' +
      '(breaking changes while adoption is low, until 2027-01-31) the note becomes a union on `kind` in ' +
      'this release.',
  },
};
