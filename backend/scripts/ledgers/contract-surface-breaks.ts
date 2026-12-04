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

/**
 * D-301 (owner ruling of 2026-12-02): `customFieldInputSurfaceSchema` gained
 * `'organization.account'` in #2067, widening the `customerInput` of every
 * definition these six methods return. One shape, six ids.
 */
const D_301: SanctionedContractBreak = {
  base: 'v0.113.0',
  finding: 'contract-changed-without-deprecation',
  ruling: 'D-301',
  upgradeNote: 'after-0-114-0-custom-field-input-surface',
  why:
    'Merged in #2067 before the comparison was instrumented; a widened return type has no ' +
    'deprecation path short of duplicating six methods, and reverting a shipped buyer feature ' +
    'to stage it is worse than announcing it.',
};

/**
 * D-296.15 (owner ruling and sanction of 2026-12-04, `specs/189-command-middleware/`
 * FR-067, issue #2207): the `buyerSelfService` option of
 * `customerAccountCommandPort.createStandalone` is the caller's
 * `BuyerSelfServiceCallGrant`, and a bare `true` no longer compiles.
 *
 * Its sibling, `create`, lost the `buyerSelfService` field of
 * `CustomerAccountCreateInput` and gained the option in the same change. That
 * comparison reports nothing to license — an input with an extra optional
 * field is still assignable, so the old call still type-checks — and an entry
 * for it would be `stale-contract-break`. The upgrade note announces both.
 */
const D_296_15: SanctionedContractBreak = {
  base: 'v0.113.0',
  finding: 'contract-changed-without-deprecation',
  ruling: 'D-296.15',
  upgradeNote: 'after-0-114-0-buyer-self-service-call-grant',
  why:
    'A boolean option lets any installed module that resolves the port have the field rules ' +
    'skipped on an account it creates; a deprecation release would keep that open for a release, ' +
    'and no consumer outside the tree is known to pass it.',
};

/** Keyed by contract-surface entry id, e.g. `port:organizationWritePort#create`. */
export const SANCTIONED_CONTRACT_BREAKS: Readonly<Record<string, SanctionedContractBreak>> = {
  'port:customFieldDefinitionReadPort#listForEntity': D_301,
  'port:customFieldDefinitionReadPort#listForEntityFresh': D_301,
  'port:customFieldDefinitionReadPort#getById': D_301,
  'port:customFieldDefinitionService#applyCreate': D_301,
  'port:customFieldDefinitionService#applyUpdate': D_301,
  'port:customFieldDefinitionService#applyRenameKey': D_301,
  'port:customerAccountCommandPort#createStandalone': D_296_15,
};
