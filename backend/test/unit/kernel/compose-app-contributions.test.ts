/**
 * The split T118 performed, asserted rather than reviewed
 * (`specs/110-instance-repository/` T118; `contracts/instance-repository.md`
 * R1.4 and R2.4).
 *
 * ## The question this file answers, and why it is not harness-parity's
 *
 * `harness-parity.test.ts` asks whether the **two roots agree**. This asks
 * something the two roots agree about perfectly either way: *which side of the
 * package boundary each contributed name is on*. Before T118 both roots wrote
 * all 61 out; a reader comparing them found no difference, because the
 * difference is between a deployment and the platform, not between two
 * deployments.
 *
 * Three properties, and each one fails in a different direction:
 *
 *   1. **Disjoint.** A name contributed on both sides is registered twice, and
 *      the second write silently wins. Which one that is depends on the order
 *      the platform calls the callback in, which is property 3.
 *   2. **The platform's set is exactly the names whose value expression names
 *      no module.** That is the classification the row enumerated, and it is
 *      the whole rule for what may cross: a value built out of a module's
 *      services cannot live in `@endora-commerce/platform` (D-52/D-53).
 *   3. **Ordered.** The platform contributes first and the caller second, so a
 *      deployment that genuinely wants a different answer for one of the
 *      platform's names can still say so. Reversed, the platform would
 *      overwrite a deployment's deliberate override with the default — which is
 *      exactly D-45's failure mode, one layer out.
 *
 * ## And the two shapes a client's tree needs, which are compile-time
 *
 * R2.4 says an instance holds no composition root: it calls `composeApp` and
 * supplies **no** contribute callback. That is a statement about the *type*, so
 * it is asserted where a type is asserted — the two declarations below compile
 * or they do not, and `pnpm --filter backend run typecheck` is the instrument.
 * A runtime proof would need a database, a Redis and an installed module set,
 * which is `boot-gate`'s job and not a unit test's.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import type { ComposeAppOptions } from '@endora-commerce/platform/composition';

const productionPath = fileURLToPath(new URL('../../../src/composition.ts', import.meta.url));
const platformPath = fileURLToPath(
  new URL('../../../../packages/platform/src/composition/compose-app.ts', import.meta.url),
);

/**
 * R2.4, as `tsc` reads it: a deployment root is the only argument an instance
 * has, and everything else is the platform's.
 *
 * The value is unused deliberately — the assertion is that the annotation
 * compiles. `contribute`, `composition`, `values`, `plugins`, `scopedPlugins`,
 * `buildTenantContext`, `decorationOrder` and `declaredOmissions` are every
 * other member, and a required one added to that list breaks this line rather
 * than an instance somebody scaffolds a month later.
 */
const INSTANCE_OPTIONS = { deploymentRoot: '/srv/endora' } satisfies ComposeAppOptions;

/**
 * And the reference deployment's shape, which is the other half of the same
 * claim: supplying a callback is *allowed*, so the fork D-207 refuses is a
 * thing this repository's root may do and an instance's may not.
 */
const REFERENCE_OPTIONS = {
  deploymentRoot: '/srv/endora',
  contribute: () => undefined,
} satisfies ComposeAppOptions;

/** Every name a `contribute({ … })` call in one source passes, in source order. */
function contributedNames(path: string): string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.ES2022,
    true,
  );
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'contribute' &&
      node.arguments[0] !== undefined &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      for (const property of node.arguments[0].properties) {
        if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
          names.push(property.name.text);
        } else if (ts.isShorthandPropertyAssignment(property)) {
          names.push(property.name.text);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return names;
}

/**
 * The twenty the platform holds, enumerated rather than counted.
 *
 * The row that specified this work lists them by name and says why: *"the
 * classification is a reading of 61 value expressions and not a machine
 * derivation, and a reader has to be able to disagree with a member"*. So this
 * is a ledger, and the two-way comparison below is what makes disagreeing with
 * a member an edit to this file rather than a silent drift.
 *
 * Every one is a kernel sub-kernel's object, a host value or an environment
 * read. Two are worth naming because they are the soft edge of the
 * classification and a reader should meet it here rather than derive it:
 * `salesChannelCodeIdPort`'s `codeById` half reads `sales_channels`' own gated
 * `salesChannelsService` port by container name, and `credentialsSettingsPort`
 * hands over the settings kernel's service under a second name. Neither names
 * a module in an import, which is the criterion; both resolve a module's
 * registration lazily, which is what every port read in a composition does.
 */
const PLATFORM_CONTRIBUTIONS: readonly string[] = [
  // T118b — the actor-shaped names (nine until issue #2474 removed
  // `inventory`'s). They answer *who is asking?* off `request.actor` and
  // nothing else, and they stayed behind through T118 for a
  // reason that was never about their value expressions: the
  // `declare module 'fastify'` block that puts `actor` on `FastifyRequest` was
  // `auth`'s, so a platform file reading it depended on a module. The block is
  // `packages/platform/src/http/request-actor.ts` now and the shape is
  // `@endora-commerce/contracts`', so the criterion above admits them unchanged.
  'adminAuditActorResolver',
  'adminContextResolver',
  'cartActorResolver',
  'catalogAdminAuditContext',
  'customerAccountIdResolver',
  'customerActorResolver',
  'customerContextResolver',
  'priceListsAdminAuditContext',
  // T118's twenty.
  'blogStorefrontDeps',
  'catalogRunBulkOperationWorker',
  'credentialsSettingsPort',
  'lifecycleActivationPropagation',
  // T141's one addition, and it arrives by moving rather than by appearing.
  // `backend/src/composition.ts` contributed it as
  // `() => lifecycleRef?.handle.registry`, which is `buildStaticRegistry` of the
  // resolved set — the same expression the platform now evaluates over the set
  // it already holds, so the value crossing the boundary names no module. It had
  // to move because an instance contributes nothing (R2.4): the name resolved to
  // nothing there and the boot died in `_i18n`'s bundle reconcile, and a default
  // contributed on both sides would be the silent overwrite the disjointness
  // assertion below refuses.
  'lifecycleManifestRegistry',
  // The same movement for the same reason, later: the orchestrator the module
  // list is served from. The reference deployment contributed it as
  // `lifecycle.handle.orchestrator`, built from an ORM, two Redis clients, the
  // audit log and the resolved manifest set — nothing that names a module — and
  // an instance contributes nothing (R2.4), so `GET /api/v1/admin/modules`
  // answered 404 in every scaffolded instance and `/platform/modules`, the
  // screen Principle XVII's operator switch lives on, rendered "Resource not
  // found". The sum below does not move: one name changed sides.
  'lifecycleOrchestrator',
  // The tenth actor-shaped name, added by `specs/117-instance-bring-up/`
  // Phase 6. T118b left it in the deployment's `values` with a comment saying
  // it stayed *because* it reads `request.actor` — and T118b is the merge
  // request that moved that augmentation into the platform, so the stated
  // blocker expired in the commit meant to clear it. Its value expression names
  // no module, which is this list's criterion unchanged.
  'customerOrganizationIdResolver',
  'mfaDefaultChannelIdResolver',
  'moduleQueueRedis',
  'modulePresenceProbe',
  'priceListsEnableStatusSweeper',
  'pwaRunWorkers',
  'salesChannelAccessCache',
  'salesChannelAccessPort',
  'salesChannelBridgeRegistry',
  // Spec 202 (R-10) — the membership-governor contribution point, a sub-kernel object like the
  // bridge registry above.
  'salesChannelMembershipGovernors',
  // Issue #3268 — the membership admission checks, beside the governors.
  'salesChannelMembershipAdmissionChecks',
  'salesChannelCodeIdPort',
  'salesChannelMembershipPort',
  'salesChannelResolutionPort',
  'salesChannelsCache',
  'searchRunWorkers',
  'settingsCache',
  'settingsChannelResolver',
  'settingsModulePresence',
  'settingsReadPort',
  'settingsSecretEncryptionKey',
  'webhooksRunWorkers',
];

/**
 * The names that are on neither list because their **module** owns them.
 *
 * `ordersAdminScopeResolver` stood here alone, as *"the tenth actor-shaped
 * name"*, with a paragraph saying it stays with the reference deployment:
 * `resolveAdminOrdersScope` reads `admin_users` and `admin_roles` in raw SQL
 * and branches on `admin_roles.code === 'sales_representative'`, which is a
 * module's table and a module's business rule, so moving it would have put the
 * first SQL read of a module-owned table inside `@endora-commerce/platform`.
 *
 * **That argument is right and its conclusion was one step short**
 * (`specs/117-instance-bring-up/` Phase 6). What follows from "a module's table
 * and a module's business rule" is *that module* — not a composition root. The
 * name was defaulted by nobody, so every composition that is neither
 * `backend/src/composition.ts` nor `backend/test/helpers/test-server.ts` could
 * not resolve it, and a client's instance is exactly that composition: it calls
 * `composeApp` and contributes nothing (R2.4). `orders` registers it now, over
 * `adminUserReadPort` and `adminRolePort` with both edges declared, which is
 * also how the SQL leaves the root.
 *
 * The nine beside it are the same finding in five other modules:
 * `quote_requests`' two RFQ context resolvers and its tax rate, `customers`'
 * moderation actor, `ksef`'s seller NIP, `newsletter`'s nine-member bridge, and
 * `catalog`'s three adapters. What stayed after that phase was the deployment's
 * own `buildTenantContext`, which went on calling `resolveAdminOrdersScope` for
 * its admin arm. It has gone the same way since: the mapping is the platform's
 * default and the role decision is `organizations`' `adminTenantScopePort`, so
 * the root supplies no mapping at all.
 *
 * The assertion is two-way. A name here must be contributed by **neither**
 * side — one of them taking it back is a module default silently overwritten,
 * which is what this whole file exists to make impossible.
 */
const MODULE_OWNED_FORMER_CONTRIBUTIONS: readonly string[] = [
  'catalogExternalAvailability',
  'catalogImagePlaceholderUrl',
  'catalogSearchReindex',
  'customerModerationActorResolver',
  'ksefSellerNipResolver',
  'newsletterBridge',
  'ordersAdminScopeResolver',
  'rfqAdminContextResolver',
  'rfqCustomerContextResolver',
  'rfqTaxRateResolver',
];

describe('T118 — the contribution wiring is the platform’s and the values are not', () => {
  it('leaves the four module-owned names to their modules, on both sides', () => {
    const deployment = new Set(contributedNames(productionPath));

    for (const name of MODULE_OWNED_FORMER_CONTRIBUTIONS) {
      expect(deployment.has(name), `${name} is contributed by the deployment again`).toBe(false);
      expect(PLATFORM_CONTRIBUTIONS).not.toContain(name);
    }
  });

  it('holds exactly the names whose value expression names no module', () => {
    // Both directions in one comparison. A name added to `composeApp` and not
    // here is a value that crossed the boundary with nobody deciding; a name
    // here that `composeApp` no longer contributes is a ledger entry describing
    // nothing, which is how a set like this comes to be believed.
    expect([...new Set(contributedNames(platformPath))].sort()).toEqual(
      [...PLATFORM_CONTRIBUTIONS].sort(),
    );
  });

  it('shares no name with the reference deployment’s own contributions', () => {
    // Two registrations of one name is not an error anywhere — `contribute`
    // overwrites — so the second write wins in silence and which one it is
    // depends on the order below. This is the assertion that makes that
    // impossible rather than merely unlikely.
    const deployment = new Set(contributedNames(productionPath));
    const both = PLATFORM_CONTRIBUTIONS.filter((name) => deployment.has(name)).sort();

    expect(both, 'contributed on both sides of the package boundary').toEqual([]);
  });

  it('leaves the reference deployment the rest of the fifty-four', () => {
    // The vacuous-pass guard, and the reason the number is here rather than in
    // the row: a `composition.ts` whose contributions the parser stopped seeing
    // would satisfy the disjointness above perfectly.
    //
    // **61 -> 59 -> 58 -> 57 -> 55 -> 54 -> 53, and the total is expected to fall.** This is a ledger
    // derived *about* the contributions rather than a copy of them, so T118c's
    // sweep — which drains the 31 cross-module names into ports, module by
    // module — reds it once per target module, in a merge request that has no
    // reason to open this file. That is the failure mode AGENTS.md records for
    // `module-removal.test.ts`, and the answer is the same: re-derive the number
    // in the merge request that moves it, never widen the assertion. The first
    // two are `assets_library`'s (`assetsLibraryService`, contributed by both
    // roots and resolved by nobody, and `cmsAssetResolver`, now `cms`' own
    // registration over `assetsLibraryPort`). The third is `returnsBridge`, one
    // name carrying eight members — the four settlement ports `returns` now
    // resolves and declares, the address and the language that became that
    // module's `services/notification-context.ts`, and two actor resolvers that
    // were the platform's own contributions under a second pair of names. A
    // bridge falls out of this count as one, which is worth knowing when reading
    // the remaining seven: the count measures names, and the work is per member.
    // The fourth is `mfaActorBridge`, and it is that lesson again with a sharper
    // edge: one name carrying **six** members, of which two were duplicate
    // spellings of `customerActorResolver` and `adminContextResolver` — names the
    // platform contributes eleven lines above this ledger — and four were
    // `admin_users`' and `customer_accounts`' published ports, both modules
    // already in `mfa`'s manifest `dependencies`. Two of the six were declared
    // optional and supplied by production alone, so the harness ran without a
    // password verifier and without an account-e-mail resolver and no test in the
    // tree could see either; `backend/test/integration/mfa/account-identity-wiring.test.ts`
    // is where they are asserted now.
    // The fifth is `productFeedsBridge`, one name carrying **four** members, and
    // it is the first target whose drain needed three publications at once:
    // `assets_library` had no publishable byte surface at all — its in-process
    // `StorageAdapter` names `NodeJS.ReadableStream`, declares an *optional*
    // method (D-97.3) and answers `getForBackend` with a union whose second arm
    // cannot stream, which is why both of its consumers probed for `open` at the
    // call site and why this root's closure threw in that branch — so
    // `ObjectStoragePort` is new; `inventory`'s availability port existed and
    // carried no type argument, so a consumer had no name to import; and
    // `catalog`'s subtree walk moved out of an unpublished container name onto
    // `catalogCategoryReadPort`. The fourth, FR-043's stable-URL rule, went to
    // its owner as `assetReadPort.resolvePublicUrls`, because only the owner can
    // tell a stable URL from a signed one.
    // The fifth is `megamenu`'s pair, and the sixth is `pwaBridge`: one name,
    // **eight** members, and the third bridge in a row to go entirely. Six of
    // the eight were published ports or names the platform already contributes
    // — `assetsLibraryPort`, the kernel's `salesChannelResolutionPort`,
    // `orderReadPort`, `adminAuditActorResolver` and `request.actor` — one was
    // the `resolveAuditContext` duplicate `mfa` found in its own bridge two
    // targets earlier, and one, `resolveChannelIdByCode`, was called by nothing
    // at either end and is deleted rather than drained. `pwaRunWorkers` is not
    // in this movement: the flag is a deployment decision and the platform's
    // own contribution, so it counts on the other side of the sum.
    // The floor below read `> 30` and is now `> 0`, because it was a **second**
    // number the sweep moves and it moved first: this drain took the deployment
    // to exactly 30. It was never the guard it looks like — a walk that stopped
    // seeing contributions reads 0 and fails the sum. What is left of it is the
    // claim that the deployment still contributes something at all, which is
    // what makes the sum a reading of two populations rather than one.
    const deployment = new Set(contributedNames(productionPath));

    // **Issue #3112 drained the last of them, so the claim is now the opposite one**: the reference
    // deployment contributes nothing, because a name it filled was a part every shop made with
    // `endora new instance` lacked. That the walk still sees contributions is proved by the case above, which
    // reads the platform's own list with it, and that it reads this file by the call the file still holds.
    expect(readFileSync(productionPath, 'utf8')).toContain('composedModules.contribute({');
    expect([...deployment], 'a shop made with `endora new instance` lacks these parts').toEqual([]);
    // **53 since feature 120's `salesChannelBridgeRegistry` arrived, and the
    // number below is re-derived on this tree rather than incremented from the
    // one above.** It was 52 while `invoicesBridge` was the last movement; the
    // registry is a platform contribution and not a deployment one, so the whole
    // of the change falls on `PLATFORM_CONTRIBUTIONS`' side of the sum. The
    // paragraph that follows is kept because it is the reason this file is read
    // at all.
    //
    // **53 was re-measured on the union and not carried from either side.** Both
    // `product_feeds` and `pwa` drained from a tree contributing 55, so each
    // branch correctly recorded 54 against its own base and the two numbers are
    // the same number for different reasons. A rebase that took either side
    // whole would have asserted one bridge's removal and silently un-asserted
    // the other's — which is what a ledger derived *about* the contributions
    // costs when two targets land together, and why this one is measured on the
    // combined tree rather than decremented.
    //
    // **53 -> 44, measured on this tree by `specs/117-instance-bring-up/`
    // Phase 6 and not decremented by hand.** Ten names left the deployment for
    // the modules that read them — the block above — and one, the tenth
    // actor-shaped name, moved from the deployment's `values` into
    // `composeApp`, so it joins `PLATFORM_CONTRIBUTIONS` rather than leaving the
    // sum. A `values` entry is not a contribution and was never counted here,
    // so the arithmetic is -10 +1 and not -11 +1.
    //
    // It is the largest single fall this number has taken and the reason is
    // worth writing down rather than the arithmetic: the ten were not
    // *overrides*, which is what a contribution is. Nothing defaulted any of
    // them, so they were **required** values supplied through the override
    // window, and the cost of that fell entirely on the compositions that are
    // neither of the two roots — which is every client instance.
    //
    // **44 -> 43, measured on this tree by `specs/134-paid-module-extraction/`
    // T126.** `ksefVerificationResolver` left the deployment and went nowhere:
    // `ksef` now registers its PDF block, verification read included, into
    // `invoices`' own registry from its composition, so an instance that
    // contributes nothing prints the QR too. It is deliberately not added to
    // the two-way list above: the name no longer exists anywhere, and a free
    // test is no place to keep a departing module's name alive.
    //
    // **43 -> 45, measured on this tree by `specs/154-sales-channel-access/`.**
    // `salesChannelAccessPort` and `salesChannelAccessCache` arrived, both
    // composed off `composeSalesChannelsKernel` and contributed by the platform,
    // so the whole of the change falls on `PLATFORM_CONTRIBUTIONS`' side, as
    // feature 120's registry did.
    //
    // **45 -> 46, measured on this tree by `specs/202-product-visibility-rules/` T063.**
    // `salesChannelMembershipGovernors` arrived, composed off `composeSalesChannelsKernel` and
    // contributed by the platform, so the change falls on `PLATFORM_CONTRIBUTIONS`' side.
    //
    // **46 -> 45, measured on this tree by issue #2474.** `inventoryAdminAuditContext`
    // left the platform and went nowhere: every inventory admin write is a
    // Command, and the Command Bus names the actor, so nothing read it.
    //
    // **45 -> 44, issue #3096.** `organizationsLoginHook` left the reference deployment: `carts` and
    // `comparisons` register what a sign-in does, so an instance that contributes nothing does it too.
    //
    // **44 -> 42, issue #3109.** `paymentEmailSender` and `shipmentEmailSender` left the reference
    // deployment: `payments` and `shipments` read `transactional_emails`' sender themselves.
    //
    // **42 -> 41, issue #3110.** `mfaSocialAccountResolvers` left the reference deployment: `mfa` asks
    // `customer_accounts` and `admin_users` itself.
    //
    // **41 -> 39, issue #3111.** `cartShoppingListBridge` and `shoppingListServiceSink` left the reference
    // deployment: `shopping_lists` registers itself in `carts`' `cartShoppingListRegistry`.
    //
    // **39 -> 35, issue #3112.** `promotionRuleTargets`, `auditActorResolver`, `transactionalEmailAssetUrl` and
    // `newsletterEmailBranding` left the reference deployment: each module fills its own.
    //
    // **35 -> 36, issue #3268.** `salesChannelMembershipAdmissionChecks` arrived, composed off
    // `composeSalesChannelsKernel` like the governors.
    expect(deployment.size + PLATFORM_CONTRIBUTIONS.length).toBe(36);
  });

  it('contributes before the caller’s callback, so a deployment can still override', () => {
    // Position, not presence. `contribute` overwrites whatever a name held, so
    // the platform's own defaults have to land *first*; reversed, the platform
    // would overwrite a deployment's deliberate override with its default, and
    // nothing would report it.
    const source = readFileSync(platformPath, 'utf8');
    const firstPlatformContribution = source.indexOf('composedModules.contribute({');
    const callerCallback = source.indexOf('await options.contribute?.(composedContext);');

    expect(firstPlatformContribution, 'the platform contributes nothing').toBeGreaterThan(0);
    expect(callerCallback, 'the caller’s callback is never invoked').toBeGreaterThan(0);
    expect(callerCallback).toBeGreaterThan(firstPlatformContribution);
  });

  it('lets an instance compose with a deployment root and nothing else (R2.4)', () => {
    // The two `satisfies` declarations at the top of this file are the
    // assertion; `tsc` is the instrument and this case is what stops them being
    // deleted as unused. An instance that had to supply a callback would be a
    // client tree contributing over a name a module defaults, which is the fork
    // D-207 refuses arriving one registration at a time.
    expect(INSTANCE_OPTIONS.deploymentRoot).toBe('/srv/endora');
    expect(REFERENCE_OPTIONS.contribute).toBeTypeOf('function');
  });
});
