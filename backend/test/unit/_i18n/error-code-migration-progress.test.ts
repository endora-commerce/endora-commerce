import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { resolvedManifestEntries } from '../../../src/lifecycle/registered-manifests.js';
import { CHAIN_ANSWERS_AS_MODULE_IDS } from '../../fixtures/error-code-routing/chain-answers.js';
import {
  MINTED_ERROR_CODES,
  REHOMED_ERROR_CODES,
} from '../../fixtures/error-code-routing/reference-ledgers.js';
import {
  describeLedgerFaults,
  describeMigrationGaps,
  EmptyLedgerReferenceError,
  EmptyMigrationScopeError,
  findLedgerFaults,
  findMigrationGaps,
  intendedRouting,
  type LedgerReferences,
  type MintedCode,
  type OwnershipTier,
  type ReferenceLedgers,
  type RehomedCode,
} from '../../helpers/error-code-routing.js';

/** The declared addends of the reference side, as every reader takes them. */
const LEDGERS: ReferenceLedgers = {
  rehomed: REHOMED_ERROR_CODES,
  minted: MINTED_ERROR_CODES,
};

/**
 * Feature 090 Phase 3 — **a migrated module has migrated completely.**
 *
 * `specs/090-module-owned-error-codes/contracts/error-code-declaration.md` §6.4
 * made the migration one merge request per owning module, and
 * `error-code-routing-equality.test.ts` is what each of those merge requests was
 * measured by. That harness compares the map the composition roots inject to the
 * frozen chain capture, and it was exactly right about what it measured — but
 * while the migration was in flight the injected map was
 * `composeErrorTranslationTargets`, the declarations laid *over* the chain
 * (§6.7), so **it could not see an incomplete migration**. A module that
 * declared ten of the thirteen codes it owned still produced a composed map that
 * answered correctly for all thirteen: the chain covered the other three. The
 * harness reported nothing, the merge request was green, and the shortfall would
 * have arrived on the merge request that deleted the chain, as three codes that
 * route nowhere and one reviewer with eighteen merge requests to re-read.
 *
 * This file closes that. For every module on the roster below, the codes its
 * manifest declares are **exactly** the codes the frozen capture routes to it,
 * in both directions.
 *
 * **The roster was the Phase 3 progress ledger.** Adding a module to it was the
 * one line each migration merge request added here; the ratchet below refuses a
 * module that declares codes without being on it, so the roster cannot drift
 * behind the manifests. It holds all eighteen, Phase 3 is complete, and Phase 4
 * has deleted the chain — so this file is now the standing proof that the
 * deletion lost nothing, per module, and the ratchet is what will refuse a
 * silent re-homing when D-129's sweep runs.
 *
 * **A module that minted every code it owns is on it too**, and it has to be:
 * the ratchet is an equality, so leaving such a module off is a red, and adding
 * it without the reference knowing about its codes is `EmptyMigrationScopeError`
 * — the capture routes nothing there, because the chain was already deleted when
 * they were created. Both are one question, answered by the same reference side
 * the equality harness uses: `capture ⊕ minted`
 * (`test/fixtures/error-code-routing/reference-ledgers.ts`). The refusal itself
 * is untouched, so a module *nothing* routes to is still refused.
 *
 * **And this is where D-129's sweep is measured** (`d129-sweep.md` §3.3). The
 * completeness question is asked against `capture ⊕ rehomed ⊕ minted`, which is
 * what stops the same refusal from firing for the seventeen of the sweep's twenty
 * receiving modules the capture routes nothing to. The roster grows to 35 over
 * the sweep, one receiving module per merge request, on exactly the terms Phase 3
 * used — except for a receiver that is on it already, which grows in place
 * instead. Three of MR 4's six are that case (`catalog`, `orders` and `mfa` all
 * declared codes in Phase 3): the equality below is per module, so those three
 * are measured by this file before and after the batch while their roster line
 * never moves.
 *
 * `specs/090-module-owned-error-codes/migration-runbook.md` is the procedure the
 * roster is filled in by.
 */
const MIGRATED_MODULES: readonly string[] = [
  // The platform block: 100 codes, the one roster entry whose id is not the
  // chain's answer for them. See the note on `CHAIN_ANSWER_ALIASES` in
  // `test/fixtures/error-code-routing/chain-answers.ts`.
  '_i18n',
  // Minted (`specs/193-admin-form-extensions/` WP-B): the field-rule check's
  // and `fieldSlotHook`'s three codes are `_lifecycle`'s, the manifest of the
  // platform's own surfaces, beside the `fieldRules.*` sentences each detail is
  // worded from; `MINTED_ERROR_CODES` accounts for them.
  '_lifecycle',
  // Tier B, MR 5 — the four receivers that had to **create** an i18n bundle.
  // `credit_limits`, `api_keys`, `addresses` and `webhooks` declare their first
  // code here, and each of the eleven carries a `REHOMED_ERROR_CODES` entry, so
  // `capture ⊕ rehomed` is again what makes these four roster entries
  // answerable. Nine placeholder sentences left `_i18n`'s bundle with them: six
  // were written as prose in the receiving module's own bundle and three were
  // deleted and ledgered. `api_keys` is the first module in the platform whose
  // bundle installs zero entries, which is `d129-sweep.md` §5.4's default and
  // the reason that merge request ran the boot gate.
  'addresses',
  // Tier C, MR 6 — the first of the two batches the sweep keeps unbatched
  // because they move prose somebody wrote. Three codes, and one of them,
  // `ADMIN_ROLE_IN_USE`, is the sweep's only multi-token sentence: four of its
  // six bundle keys are the ones the envelope reads, the base pair being
  // unreachable at both raise sites. The module creates its i18n bundle in the
  // same change and every code arrives with prose, so
  // `UNTRANSLATED_ERROR_CODES` does not move.
  'admin_roles',
  // Minted, not migrated: `ADMIN_USER_ROLE_REQUIRED` is this module's first
  // code and the frozen capture holds none, so `MINTED_ERROR_CODES` is what
  // accounts for it.
  'admin_users',
  'api_keys',
  'assets_library',
  'blog',
  'carts',
  'catalog',
  'cms',
  'comparisons',
  'credentials',
  'credit_limits',
  // Minted with the module (`specs/143-crm-sales-opportunities/`): `crm` did not
  // exist when the prefix chain was deleted, so the frozen capture holds none of
  // its codes and `MINTED_ERROR_CODES` is what accounts for them.
  'crm',
  // Minted with the module (`specs/163-projects-and-tasks/`): its three
  // `TASK_*` codes were created after the chain was deleted, so
  // `MINTED_ERROR_CODES` accounts for them.
  'tasks',
  // Minted by `specs/174-product-editor-scope-switcher/`: `import_export`'s first codes are the
  // three `IMPORT_PROFILE_*` refusals, created after the chain was deleted, so
  // `MINTED_ERROR_CODES` accounts for them.
  'import_export',
  // Minted with the module (`specs/163-projects-and-tasks/`): its `PROJECT_*`
  // codes were created after the chain was deleted, so `MINTED_ERROR_CODES`
  // accounts for each in the change that first raises it.
  'projects',
  // Minted with the module (`specs/213-url-redirects/`): its `URL_REDIRECT_*`
  // codes were created after the chain was deleted, so `MINTED_ERROR_CODES`
  // accounts for each.
  'url_redirects',
  // Feature 218 — its codes are minted, so the ledger entries and this line arrived together.
  'filter_landing_pages',
  // The remaining six receiving modules of Tier A (MR 3), on exactly the terms
  // the MR 2 note below states: the capture says `core` for all seventeen of
  // their codes, so `capture ⊕ rehomed` is what makes these entries answerable,
  // and each of the seventeen carries a `REHOMED_ERROR_CODES` entry naming its
  // tier and its reason. `shopping_lists` is the first receiver in the sweep to
  // create an i18n bundle, and the only one so far whose codes arrive with a
  // sentence rather than a ledger entry.
  'custom_fields',
  // Minted with the module (`specs/152-compare-pdf-template/`): its six
  // `DOCUMENT_*` codes were created after the chain was deleted, so
  // `MINTED_ERROR_CODES` accounts for them.
  'document_templates',
  // Minted with the module (issue #379): its two `ADMIN_FEEDBACK_*` codes were
  // created after the chain was deleted, so `MINTED_ERROR_CODES` accounts for
  // them.
  'admin_feedback',
  // Tier B, MR 4 — the first batch of the sweep whose receivers all already ship
  // an i18n bundle, and the first that deletes from one. `catalog`, `orders` and
  // `mfa` were on this roster from Phase 3 and simply grow; `customer_accounts`,
  // `newsletter` and `promotions` declare their first code here. Eight
  // placeholder sentences left `_i18n`'s bundle with the twenty codes: four were
  // rewritten as prose in the receiving module's own bundle and four were
  // deleted and ledgered, D-186 §2 refusing to *carry* a placeholder while
  // `d129-sweep.md` §5.4 keeps *writing* one available.
  'customer_accounts',
  'customers',
  // Minted (issue #632): `DELIVERY_METHOD_IN_USE` and
  // `DELIVERY_METHOD_USAGE_UNKNOWN` are this module's first codes and were
  // created after the chain was deleted, so `MINTED_ERROR_CODES` accounts for
  // them.
  'delivery_methods',
  'dictionaries',
  // Minted with the modules (feature 119): neither `invoice_ledger` nor `infakt`
  // existed when the prefix chain was deleted, so the frozen capture holds none
  // of their five codes and `MINTED_ERROR_CODES` is what accounts for them. The
  // split is `pim_connector` / `pim_unopim`'s — the shared layer owns the three
  // whose noun is the ledger, including the one only the adapter raises, and the
  // adapter owns the two whose noun is the vendor. The roster line is the other
  // half: the ledger alone would say where each code belongs and leave the
  // manifest's declaration unmeasured.
  // The shared ERP layer (`specs/130-comarch-xl-sync/`). It mints its one code
  // rather than receiving it, so the reference side that makes this entry
  // answerable is the minting half alone: one `MINTED_ERROR_CODES` entry, and
  // nothing in the frozen capture. The Comarch XL connector minted ten more
  // beside it and sat on this roster until it left for the paid repository
  // (feature 134, T069), taking its codes and their `MINTED_ERROR_CODES`
  // entries with it.
  'erp_connector',
  // Feature 170 (`specs/170-forms-module/`): mints its codes with the module, one
  // `MINTED_ERROR_CODES` entry each and nothing in the frozen capture — the
  // shape of `tasks` above.
  'forms',
  // `infakt` was here — its two codes were minted with it — and left this
  // repository with them (feature 134, T069).
  'inventory',
  'invoice_ledger',
  'invoices',
  // The first two receiving modules of D-129's remaining sweep (MR 2, Tier A).
  // The frozen capture routes none of their codes to them — it says `core` for
  // all twenty — so the reference side that makes this roster entry answerable
  // is `capture ⊕ rehomed`, and each of the twenty carries a
  // `REHOMED_ERROR_CODES` entry naming its tier and its reason.
  // `ksef` was here — Tier A, MR 2 re-homed its seven codes from `_i18n` — and
  // left this repository with them (feature 134, T069).
  'megamenu',
  'mfa',
  'orders',
  // Tier C, MR 7 — the sweep's largest batch and the last of Tier C. Eight
  // codes, of which two are raised by a module that does not own them
  // (`ORG_OWNER_DEPLETION` by `customers`, `ORGANIZATION_SUSPENDED` by
  // `orders`) and two are always tokened, so their four written sentences were
  // unreachable and the three sub-keys an operator meets are new. The module
  // creates its i18n bundle in the same change, all eight arrive with prose,
  // and `UNTRANSLATED_ERROR_CODES` **shrinks** by one — `ORG_OWNER_DEPLETION`
  // had no sentence anywhere and now has one.
  'organizations',
  // `pim_ergonode` was here — Tier A, MR 2 re-homed its thirteen codes from
  // `_i18n` — and left this repository with them (feature 134, T055).
  // Minted with the modules (feature 089, !1282): neither `pim_connector` nor
  // `pim_unopim` existed when the prefix chain was deleted, so the frozen
  // capture holds none of their thirteen codes and `MINTED_ERROR_CODES` is what
  // accounts for them. `pim_connector` owns one — the cross-connector
  // exclusivity refusal every PIM module raises; `pim_unopim` owned the other
  // twelve and left this repository with them (feature 134).
  'pim_connector',
  // Minted (issue #631): `PRODUCT_FEED_LANGUAGE_INACTIVE`,
  // `PRODUCT_FEED_CURRENCY_NOT_OFFERED` and `PRODUCT_FEED_SLUG_TAKEN` are the
  // first codes this module declares, created after the chain was deleted, so
  // `MINTED_ERROR_CODES` accounts for them. Its five older `PRODUCT_FEED_*`
  // codes are `catalog`'s by the frozen capture.
  'product_feeds',
  // Minted after the chain was deleted (!1159), so the frozen capture holds none
  // of its three codes and `MINTED_ERROR_CODES` is what accounts for them. The
  // roster's question — does this module declare exactly what the reference says
  // it owns — is the same one, and asking it of a minting module is the point:
  // the ledger entry without the roster line would leave the declaration
  // unmeasured.
  'newsletter',
  // Minted (issue #635): `PAYMENT_METHOD_IN_USE` and
  // `PAYMENT_METHOD_USAGE_UNKNOWN` are this module's first codes and were
  // created after the chain was deleted, so `MINTED_ERROR_CODES` accounts for
  // them.
  'payment_methods',
  'payments',
  'price_lists',
  // Minted (`specs/215-product-reviews/`, contracts/storefront-api.md §3): the module's first
  // codes were created after the chain was deleted, so `MINTED_ERROR_CODES` accounts for them.
  'product_reviews',
  // Minted (`specs/202-product-visibility-rules/`): the module's codes were created after the
  // chain was deleted, so `MINTED_ERROR_CODES` accounts for them.
  'product_visibility_rules',
  'promotions',
  'prompt_actions',
  // Minted (issue #641): `ONE_CLICK_UNAVAILABLE` is this module's first code and
  // was created after the chain was deleted, so `MINTED_ERROR_CODES` accounts
  // for it.
  'quick_order',
  'quote_requests',
  // Minted (`specs/182-related-payers/`): the module's codes were created after
  // the chain was deleted, so `MINTED_ERROR_CODES` accounts for them.
  'related_payers',
  // Minted (`specs/155-catalog-order-constraints/`): `RETURN_LINE_NOT_RETURNABLE`
  // is this module's first code and was created after the chain was deleted, so
  // the frozen capture holds none and `MINTED_ERROR_CODES` is what accounts for
  // it.
  'returns',
  'sales_channels',
  'search',
  // Minted (`specs/144-seo-search-engine-robots/`): `SEO_CRAWLER_TEXT_TOO_LARGE`
  // is this module's first code and was created after the chain was deleted, so
  // the frozen capture holds none and `MINTED_ERROR_CODES` is what accounts for
  // it.
  'seo',
  'settings',
  // Minted (issue #637): `SHIPMENT_ALREADY_GENERATED` is this module's first
  // code and was created after the chain was deleted, so `MINTED_ERROR_CODES`
  // accounts for it.
  'shipments',
  'shopping_lists',
  // Minted with the module (`specs/212-staff-announcements/`): its six
  // `STAFF_ANNOUNCEMENT_*` codes were created after the chain was deleted, so
  // `MINTED_ERROR_CODES` accounts for them.
  'staff_announcements',
  'transactional_emails',
  'webhooks',
];

describe('feature 090 Phase 3 — each migrated module declares exactly what it owns', () => {
  /**
   * The red proofs, first and over fixtures handed to the predicate whole
   * (`AGENTS.md`, issue #130), so each finding is shown working on input that
   * enters above the analysis rather than on a value the tree computes.
   */
  describe('the completeness predicate can go red — one proof per gap it reports', () => {
    const capture = { A_CODE: 'inventory', B_CODE: 'inventory', C_CODE: 'catalog' };

    it('reports `undeclared` for a code the capture routes to the module and the manifest omits', () => {
      expect(findMigrationGaps('inventory', ['A_CODE'], capture)).toEqual([
        { code: 'B_CODE', kind: 'undeclared', chainAnswer: 'inventory' },
      ]);
    });

    it('reports `not-owned`, naming the real owner, for a code another module owns', () => {
      expect(findMigrationGaps('inventory', ['A_CODE', 'B_CODE', 'C_CODE'], capture)).toEqual([
        { code: 'C_CODE', kind: 'not-owned', chainAnswer: 'catalog' },
      ]);
    });

    it('reports `not-owned` with no owner for a code the capture does not hold at all', () => {
      expect(findMigrationGaps('inventory', ['A_CODE', 'B_CODE', 'D_CODE'], capture)).toEqual([
        { code: 'D_CODE', kind: 'not-owned', chainAnswer: null },
      ]);
    });

    it('reports nothing for a module that declares exactly what it owns', () => {
      expect(findMigrationGaps('inventory', ['B_CODE', 'A_CODE'], capture)).toEqual([]);
    });

    it('refuses a module the capture routes nothing to, rather than calling it complete', () => {
      expect(() => findMigrationGaps('not_a_module', [], capture)).toThrow(
        EmptyMigrationScopeError,
      );
    });

    it('names every gap in the words the migrating merge request needs', () => {
      const described = describeMigrationGaps(
        'inventory',
        findMigrationGaps('inventory', ['A_CODE', 'C_CODE'], capture),
      );
      expect(described).toContain(
        '[undeclared] B_CODE: the chain routes it to inventory and the manifest does not declare it',
      );
      expect(described).toContain(
        '[not-owned] C_CODE: inventory declares it and the chain routes it to catalog',
      );
    });
  });

  describe('the tree', () => {
    it('the roster is non-empty — there is a migration to be complete about', () => {
      expect(MIGRATED_MODULES.length).toBeGreaterThan(0);
    });

    it.each(MIGRATED_MODULES)(
      '%s declares exactly the codes the frozen capture routes to it',
      async (moduleId) => {
        const entries = await resolvedManifestEntries();
        const entry = entries.find((candidate) => candidate.manifest.id === moduleId);
        expect(entry, `${moduleId} is on the Phase 3 roster and is not a registered module`).toBeDefined();

        const declared = (entry?.manifest.errorCodes ?? []).map(
          (declaration) => declaration.code,
        );
        // The capture's answers as module ids, plus the codes the capture
        // predates. `findMigrationGaps` derives the module's `owned` set by
        // filtering this map, and one of the capture's answers — `core` — is a
        // bundle namespace, not a module id: handed the raw capture it would
        // refuse `_i18n` with `EmptyMigrationScopeError` (nothing routes to it)
        // while calling the block's completeness unmeasurable. See
        // `chain-answers.ts`'s `CHAIN_ANSWER_ALIASES`. `intendedRouting` is the
        // second reconciliation at the same edge, for a module whose codes were
        // minted after the chain was deleted and for one D-129's sweep re-homes a
        // code to.
        const gaps = findMigrationGaps(
          moduleId,
          declared,
          intendedRouting(CHAIN_ANSWERS_AS_MODULE_IDS, LEDGERS),
        );
        expect(
          gaps,
          gaps.length === 0
            ? ''
            : `${moduleId}'s error-code migration is not answer-preserving. The frozen ` +
              'capture plus the two reference ledgers is the reference, and none of the ' +
              'three is edited to agree with a migration ' +
              '(specs/090-module-owned-error-codes/migration-runbook.md):\n' +
              describeMigrationGaps(moduleId, gaps),
        ).toEqual([]);
      },
    );

    /**
     * The other direction, and the reason the roster cannot quietly fall behind:
     * a module that declares codes without being listed above is a migration
     * nothing measures for completeness. The list is one line per merge request;
     * this is what makes forgetting it fail rather than pass.
     */
    it('no module declares an error code without being on the roster', async () => {
      const entries = await resolvedManifestEntries();
      const declaring = entries
        .filter((entry) => (entry.manifest.errorCodes ?? []).length > 0)
        .map((entry) => entry.manifest.id)
        .sort();
      expect(declaring).toEqual([...MIGRATED_MODULES].sort());
    });
  });
});

/**
 * **The reference ledgers are claims the tree agrees with.**
 *
 * `test/fixtures/error-code-routing/reference-ledgers.ts` declares the two things
 * the frozen capture cannot say: which codes are outside its subject because they
 * were minted after the chain was deleted, and where D-129's sweep deliberately
 * moves a routing answer. Both harnesses read them as the overlay on the capture,
 * which is what lets either be green without re-freezing the reference or
 * relaxing the comparison to a subset check.
 *
 * That overlay has authority over the reference side of two tests, so the entries
 * themselves are the thing to check. **Two directions, one implementation each**:
 *
 * - *entry → world*, here: an entry the frozen capture contradicts, whose `from`
 *   it puts elsewhere, whose `to` no manifest declares, whose destination is not
 *   a module, whose tier is not D-121's, that carries no reason, or that is in
 *   both ledgers at once.
 * - *world → entry*, in `error-code-routing-equality.test.ts`: a move the
 *   manifests made and no ledger holds is `rerouted`, a code minted and not
 *   ledgered is `unexpected` and is named by the enumeration-coverage assertion
 *   in the words an author needs.
 *
 * The second is deliberately **not** implemented twice. It is the same question,
 * and two implementations of one question are two answers waiting to disagree.
 */
describe('the reference ledgers', () => {
  /**
   * The red proofs, over references and entries handed to the predicate whole
   * (`AGENTS.md`, issue #130). They enter at the top of the analysis: nothing
   * here is a value the tree computes, and each proof isolates one fault kind so
   * that eight of the nine cannot go blind behind the ninth's red.
   */
  describe('the ledger predicate can go red — one proof per fault it reports', () => {
    const references: LedgerReferences = {
      // Codes the chain answered for — one of them moved, one stayed, one nobody
      // declares — and, absent from the capture, one the manifests declare, which
      // is what a minted code looks like.
      capture: { OLD_CODE: 'catalog', MOVED_CODE: '_i18n', ORPHAN_CODE: '_i18n' },
      declaredBy: {
        OLD_CODE: ['catalog'],
        MOVED_CODE: ['price_lists'],
        NEW_CODE: ['payments'],
        STRAY_CODE: ['price_lists'],
      },
      registeredModuleIds: ['_i18n', 'catalog', 'payments', 'price_lists'],
    };
    const wellFormed: MintedCode = {
      to: 'payments',
      reason: 'A fixture entry, so each fault is measured on input that enters above it.',
    };
    const wellMoved: RehomedCode = {
      from: '_i18n',
      to: 'price_lists',
      tier: 'T1',
      reason: 'A fixture entry, for the same reason.',
    };
    const ledger = (entries: Record<string, MintedCode>): ReferenceLedgers => ({
      rehomed: {},
      minted: entries,
    });
    const moves = (entries: Record<string, RehomedCode>): ReferenceLedgers => ({
      rehomed: entries,
      minted: {},
    });

    it('reports nothing for entries the capture and the manifests both agree with', () => {
      expect(
        findLedgerFaults(
          { rehomed: { MOVED_CODE: wellMoved }, minted: { NEW_CODE: wellFormed } },
          references,
        ),
      ).toEqual([]);
    });

    it('reports `captured-code` for a minting entry the chain answered for', () => {
      const entry: MintedCode = { ...wellFormed, to: 'catalog' };
      expect(findLedgerFaults(ledger({ OLD_CODE: entry }), references)).toEqual([
        {
          code: 'OLD_CODE',
          ledger: 'minted',
          kind: 'captured-code',
          from: null,
          to: 'catalog',
          observed: 'catalog',
        },
      ]);
    });

    it('reports `unknown-code` for a re-homing entry the frozen capture does not hold', () => {
      expect(findLedgerFaults(moves({ STRAY_CODE: wellMoved }), references)).toEqual([
        {
          code: 'STRAY_CODE',
          ledger: 'rehomed',
          kind: 'unknown-code',
          from: '_i18n',
          to: 'price_lists',
          observed: null,
        },
      ]);
    });

    it('reports `wrong-origin`, naming where the capture had it', () => {
      const entry: RehomedCode = { ...wellMoved, from: 'catalog' };
      expect(findLedgerFaults(moves({ MOVED_CODE: entry }), references)).toEqual([
        {
          code: 'MOVED_CODE',
          ledger: 'rehomed',
          kind: 'wrong-origin',
          from: 'catalog',
          to: 'price_lists',
          observed: '_i18n',
        },
      ]);
    });

    it('reports `not-a-move` for an entry whose origin and destination are the same module', () => {
      const entry: RehomedCode = { ...wellMoved, from: 'catalog', to: 'catalog' };
      expect(findLedgerFaults(moves({ OLD_CODE: entry }), references)).toEqual([
        {
          code: 'OLD_CODE',
          ledger: 'rehomed',
          kind: 'not-a-move',
          from: 'catalog',
          to: 'catalog',
          observed: null,
        },
      ]);
    });

    it('reports `unknown-tier` for a tier that is not one of D-121\'s three', () => {
      const entry: RehomedCode = { ...wellMoved, tier: 'T4' as OwnershipTier };
      expect(findLedgerFaults(moves({ MOVED_CODE: entry }), references)).toEqual([
        {
          code: 'MOVED_CODE',
          ledger: 'rehomed',
          kind: 'unknown-tier',
          from: '_i18n',
          to: 'price_lists',
          observed: null,
        },
      ]);
    });

    it('reports `double-entry` once for a code both ledgers claim', () => {
      expect(
        findLedgerFaults(
          {
            rehomed: { MOVED_CODE: wellMoved },
            minted: { MOVED_CODE: { to: 'price_lists', reason: 'A fixture entry.' } },
          },
          references,
        ),
      ).toEqual([
        {
          code: 'MOVED_CODE',
          ledger: 'rehomed',
          kind: 'double-entry',
          from: '_i18n',
          to: 'price_lists',
          observed: null,
        },
      ]);
    });

    it('reports `unknown-destination` for a module that is not registered', () => {
      const entry: MintedCode = { ...wellFormed, to: 'not_a_module' };
      expect(findLedgerFaults(ledger({ NEW_CODE: entry }), references)).toEqual([
        {
          code: 'NEW_CODE',
          ledger: 'minted',
          kind: 'unknown-destination',
          from: null,
          to: 'not_a_module',
          observed: null,
        },
      ]);
    });

    it('reports `undeclared-destination`, naming the module that does declare it', () => {
      const entry: MintedCode = { ...wellFormed, to: '_i18n' };
      expect(findLedgerFaults(ledger({ NEW_CODE: entry }), references)).toEqual([
        {
          code: 'NEW_CODE',
          ledger: 'minted',
          kind: 'undeclared-destination',
          from: null,
          to: '_i18n',
          observed: 'payments',
        },
      ]);
    });

    it('reports `undeclared-destination` with no declarer — an entry written ahead of itself', () => {
      expect(findLedgerFaults(ledger({ UNDECLARED_CODE: wellFormed }), references)).toEqual([
        {
          code: 'UNDECLARED_CODE',
          ledger: 'minted',
          kind: 'undeclared-destination',
          from: null,
          to: 'payments',
          observed: null,
        },
      ]);
    });

    it('reports `unreasoned` for an entry whose reason is blank', () => {
      const entry: MintedCode = { ...wellFormed, reason: '   ' };
      expect(findLedgerFaults(ledger({ NEW_CODE: entry }), references)).toEqual([
        {
          code: 'NEW_CODE',
          ledger: 'minted',
          kind: 'unreasoned',
          from: null,
          to: 'payments',
          observed: null,
        },
      ]);
    });

    it('names every fault in the words the merge request that wrote the entry needs', () => {
      const described = describeLedgerFaults(
        findLedgerFaults(
          {
            rehomed: {},
            minted: {
              OLD_CODE: { to: 'catalog', reason: '' },
              UNDECLARED_CODE: wellFormed,
            },
          },
          references,
        ),
      );
      expect(described).toContain(
        '[captured-code] OLD_CODE (minted): the frozen capture routes it to catalog, so the ' +
          'chain answered for it and it was not minted.',
      );
      expect(described).toContain('[unreasoned] OLD_CODE (minted)');
      expect(described).toContain('[undeclared-destination] UNDECLARED_CODE (minted)');
    });

    /**
     * The empty cases, and the asymmetry between them is the design.
     *
     * Each reference is what a whole class of fault is measured against, so a
     * reference that failed to load does not produce silence — it produces a page
     * of invented findings, which is worse (issue #113). The **ledger** is the
     * population being judged and is legally empty, on a tree where nothing has
     * been minted since the chain was deleted; it is read only after the three
     * references are checked, so an emptiness of its own can never switch a floor
     * off (issue #215, the shape !1158 met).
     */
    it('refuses an empty capture rather than judging every entry against nothing', () => {
      expect(() =>
        findLedgerFaults(ledger({ NEW_CODE: wellFormed }), { ...references, capture: {} }),
      ).toThrow(EmptyLedgerReferenceError);
    });

    it('refuses a manifest set that declares no code at all', () => {
      expect(() =>
        findLedgerFaults(ledger({ NEW_CODE: wellFormed }), { ...references, declaredBy: {} }),
      ).toThrow(EmptyLedgerReferenceError);
    });

    it('refuses an empty registered-module set', () => {
      expect(() =>
        findLedgerFaults(ledger({ NEW_CODE: wellFormed }), {
          ...references,
          registeredModuleIds: [],
        }),
      ).toThrow(EmptyLedgerReferenceError);
    });

    it('accepts empty ledgers — the sweep has not started and nothing has been minted', () => {
      expect(findLedgerFaults({ rehomed: {}, minted: {} }, references)).toEqual([]);
    });
  });

  describe('the tree', () => {
    const readReferences = async (): Promise<LedgerReferences> => {
      const entries = await resolvedManifestEntries();
      const declaredBy: Record<string, string[]> = {};
      for (const entry of entries) {
        for (const declaration of entry.manifest.errorCodes ?? []) {
          (declaredBy[declaration.code] ??= []).push(entry.manifest.id);
        }
      }
      return {
        capture: CHAIN_ANSWERS_AS_MODULE_IDS,
        declaredBy,
        registeredModuleIds: entries.map((entry) => entry.manifest.id),
      };
    };

    /**
     * What was read, reconciled against two authors who are not this file
     * (issue #244). `error-codes` is the platform's published enumeration in
     * `@endora-commerce/contracts`, against the reference side; `declarations` is
     * the resolved manifest set, against the frozen capture. A judgement over a
     * short read of either is not a lighter judgement — it is a different one, so
     * both are floors and not statistics.
     */
    it('reads a population it can name, reconciled against the enumeration and the manifests', async () => {
      const references = await readReferences();
      const enumerated: readonly string[] = Object.values(ERROR_CODES);
      const captured = Object.keys(references.capture);
      const referenced = new Set([...captured, ...Object.keys(MINTED_ERROR_CODES)]);
      const accounted = enumerated.filter((code) => referenced.has(code));
      const capturedDeclared = captured.filter((code) => references.declaredBy[code] !== undefined);

      // eslint-disable-next-line no-console -- the population is the point of the assertion
      console.log(
        `[reference-ledgers] read: rehomed=${Object.keys(REHOMED_ERROR_CODES).length} ` +
          `minted=${Object.keys(MINTED_ERROR_CODES).length} ` +
          `codes=${captured.length} modules=${references.registeredModuleIds.length} ` +
          `sources=error-codes:${accounted.length}/${enumerated.length},` +
          `declarations:${capturedDeclared.length}/${captured.length}`,
      );

      expect(enumerated.length).toBeGreaterThan(0);
      expect(references.registeredModuleIds.length).toBeGreaterThan(0);
      // The reference side accounts for the whole enumeration, and every code the
      // capture holds is declared by somebody. The counts are derived on both
      // sides rather than written down (D-100). The first is asserted in
      // `error-code-routing-equality.test.ts` too, with the message that tells an
      // author what to write; it is repeated here because it is *this* file's
      // floor — a judgement over a short capture is a different judgement, not a
      // lighter one.
      expect(accounted).toHaveLength(enumerated.length);
      expect(
        captured.filter((code) => references.declaredBy[code] === undefined),
        'a code the frozen capture holds is declared by no module, so the ledgers are being ' +
          'judged against a manifest set that is short',
      ).toEqual([]);
    });

    it('every entry describes a tree the capture and the manifests both agree with', async () => {
      const references = await readReferences();
      const faults = findLedgerFaults(LEDGERS, references);
      expect(
        faults,
        faults.length === 0
          ? ''
          : 'a reference ledger disagrees with the tree. An entry records a change that ' +
            '**has been made** — a code the chain never answered for, or a routing answer ' +
            "D-129's sweep has moved — owned by the module that declares it today, with " +
            `the reason a reviewer can disagree with:\n${describeLedgerFaults(faults)}`,
      ).toEqual([]);
    });
  });
});
