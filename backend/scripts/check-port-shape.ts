/**
 * CI check — three signals on a published port (D-97.3, issues #192 and #196).
 * **Repository-scope host** over the relocated analysis.
 *
 * The rule lives in `@endora-commerce/cli/rules/port-shape.js`
 * (`specs/101-endora-check/contracts/package-scope-layout.md` §6: one analysis,
 * two hosts). This file resolves this repository's contracts sources, its module
 * walk roots, the `./ports` subpaths its packages declare and its population
 * floor, and it supplies the four values that are statements about *this*
 * composition rather than about a source text: both ledgers below,
 * `PLATFORM_OWNED_NAMES` and `HOST_REGISTERED_PORTS`. The forwarding specifier
 * is **bare**, never a path into `dist`.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CUSTOM_FIELD_HOST_BINDINGS } from '@endora-commerce/contracts';
import {
  checkPortShape,
  collectPortShapeSources as walk,
  PORT_DOC_MARKER,
  type PortShapeInput,
} from '@endora-commerce/cli/rules/port-shape.js';

import { HOST_REGISTERED_PORTS, PLATFORM_OWNED_NAMES } from './check-port-dependencies.js';
import { refuseVacuousModulePopulation } from './lib/module-population.js';
import { requireModuleLayout } from './lib/module-roots.js';
import { modulePortsPopulation } from './lib/port-population.js';
import { reportReadSize } from './lib/read-size.js';

export * from '@endora-commerce/cli/rules/port-shape.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CONTRACTS_SRC = join(HERE, '..', '..', 'packages', 'contracts', 'src');

/** Absolute paths → sources, keyed by the layout's own spelling (T040a). */
function keyed(files: readonly string[], keyOf: (file: string) => string): Map<string, string> {
  const sources = new Map<string, string>();
  for (const file of files) sources.set(keyOf(file), readFileSync(file, 'utf8'));
  return sources;
}

function read(root: string, files: string[], prefix: string): Map<string, string> {
  const sources = new Map<string, string>();
  for (const file of files) {
    sources.set(`${prefix}${relative(root, file).split('\\').join('/')}`, readFileSync(file, 'utf8'));
  }
  return sources;
}

/**
 * Published interfaces with no registration behind them, and why each stands.
 *
 * **Two-way**: an entry whose port has gained a registration, or whose port no
 * longer exists, fails the check as stale. This is not a queue to add to — a
 * port nobody provides is what `@endora-commerce/contracts` would publish to the outside
 * world at F4, so an entry is a decision that has been taken and recorded, not
 * one deferred.
 *
 * **Empty, which is the state this ledger should be in.** Its one entry was
 * `ModuleManifestReadPort`, standing unprovided while Q2 of the Phase-P
 * unreached-port audit was open; D-98.5 answered it — module manifests are
 * platform-owned and the interface is deleted — by the retirement condition
 * that entry itself named.
 */
export const PORTS_WITHOUT_A_REGISTRATION: Readonly<Record<string, string>> = {};

/**` whose
 * name is registered by a **different** module and is not platform-owned. A
 * self-resolution is not a finding — a module naming its own registration is
 * not reaching across a boundary. A **cradle** read is not a finding either,
 * and that is a decision rather than an omission: a cradle name is a
 * contribution seam a composition root or the kernel supplies, where "name a
 * published contract" would be the wrong requirement. `PortResolution.via`
 * carries the distinction from the one function that decides it.
 *
 * **Publication is the `./ports` subpath *and* the `Container name:` marker, and
 * an entry can stand on either half being absent.** Since D-171.1 an owner that
 * has been packaged publishes its interface, so the entry goes — that is what
 * retired `carts`, `invoices`, `inventory` and `custom_fields`, whose consumers
 * had already been converted to name the subpath and whose entries only this
 * check could not see were spent. The mutual `orders` <-> `payments` pair went with T040b
 * packaging both of them, which is the second half D-171.1 predicted. The three
 * entries left all have packaged owners and stand anyway, because their
 * `ports/` declarations name the container in **prose** rather than in the
 * marker line `portDocOf` reads (`creditLimitService`,
 * `promotionUsageFinalizer`, `personalOrganizationProvisionApi`). That is an omission rather than a
 * decision, and it is recorded rather than repaired here: adding a marker
 * publishes a name, which is signal 2's subject and the owner's call.
 */
export const RESOLUTIONS_OF_UNPUBLISHED_NAMES: Readonly<Record<string, string>> = {
  // `orders:creditLimitService` stood here until `specs/130-comarch-xl-sync/`.
  // It went not because D-94.5's seam changed — `orders` still resolves the
  // `EntityManager`-carrying `CreditLimitPort`, and its `permanent: true`
  // entry in `orders`' cross-module-imports shard still says why — but because
  // this check's subject is the **name**: `comarch_xl` needs a narrow
  // grant/adjust seam on the same container registration, declared it in
  // `@endora-commerce/contracts` as `ContractorCreditLimitPort`, and gave it
  // the `Container name: creditLimitService` marker. The name is published, so
  // the entry no longer describes the tree and this check reds on it as
  // `stale`. Nothing about `orders`' resolution is settled by its removal.
  //
  // The entry below is the D-94.5 pair's surviving half: an interface the
  // **owner** declares beside its implementation, deliberately outside
  // `@endora-commerce/contracts`, because its signature carries the caller's
  // MikroORM `EntityManager` and FR-034 keeps a MikroORM type out of that
  // package. It is held there by a foreign key rather than by a convention —
  // `promotion_usages_order_fk`, `on delete restrict` — so the usage row must
  // be written inside the placement's own transaction. It is a
  // `permanent: true` entry in `orders`' cross-module-imports shard for
  // exactly that reason, and it retires the way that shard says it does: F4
  // package entry points, not a port and not a doc block. Publishing the shape
  // today would mean publishing an `EntityManager`.
  'orders:promotionUsageFinalizer':
    'D-94.5 — the twin of the entry above and the same shape: `PromotionUsageFinalizer` ' +
    'is `promotions`\' own interface, kept out of `@endora-commerce/contracts` because ' +
    '`finalizeUsage` takes the placement transaction, and held there by ' +
    '`promotion_usages_order_fk`. Retired by F4 package entry points.',
  // D-178's seam, and the same shape once more: an interface the owner declares
  // beside its implementation, kept out of `@endora-commerce/contracts` because
  // its signature carries the caller's `EntityManager`, held co-transactional by
  // a foreign key.
  'customer_accounts:personalOrganizationProvisionApi':
    'D-178 — `PersonalOrganizationProvisionApi` is declared by `organizations` beside its ' +
    'implementation and stays out of `@endora-commerce/contracts` because `provisionFor` takes ' +
    "the caller's `EntityManager` (FR-034). What holds it co-transactional is " +
    '`customer_accounts_organization_fk` (`on delete restrict`) over a column D-178 makes ' +
    '`NOT NULL`: the account row cannot be inserted before its Organization exists, and a ' +
    'second transaction cannot satisfy a foreign key against a row it cannot see. Splitting ' +
    'the two reopens the window that ruling closed — a committed account with no tenant, and ' +
    'nothing that retries. The **read**-shaped half of the same capability is published, as ' +
    "`PersonalOrganizationPort`; this name answers the write and, since issue #1966, the reads " +
    "a caller's Command must make on its own transaction — the Organization (under a share lock " +
    'when asked) and its roles — which on another connection would hold a second pooled ' +
    "connection and miss the caller's own writes. Retired by F4 package " +
    "entry points, as the matching `permanent: true` entries in this module's " +
    'cross-module-imports shard say.',
  'crm:personalOrganizationProvisionApi':
    'Issue #3914 — the entry above for its read half: the Command that removes the texts about an ' +
    'anonymised person reads the Organization on its own transaction, under a share lock, so a ' +
    'conversion to a company running at the same time waits or is seen. The method takes the ' +
    "caller's `EntityManager`, which FR-034 keeps out of `@endora-commerce/contracts`. Retired " +
    'the way the entry above is.',
};

/**
 * Custom-field hosts whose aggregate port has not landed, each with the story of
 * `specs/186-aggregate-ports/` that drains it (signal 5, FR-014).
 *
 * **Two-way, and empty**: the ledger was specified with nine entries, one per
 * host, each drained by its story's last task (T032, T053, T062, T069, T075,
 * T081, T086, T091, T096). Every one of those stories merged before the signal
 * did, so there is nothing to carry and the ledger is born drained. An entry
 * added here must name the story or issue that delivers the port; an entry whose
 * host passes, or that names no host, fails the check as stale.
 */
export const HOSTS_AWAITING_AN_AGGREGATE_PORT: Readonly<Record<string, string>> = {};

async function main(): Promise<void> {
  const listMode = process.argv.includes('--list');

  // Every root a module's source can live in, derived (feature 080, T040a).
  const layout = await requireModuleLayout('[port-shape]');
  const contractFiles = walk(CONTRACTS_SRC);
  const moduleFiles = layout.moduleWalkRoots.flatMap((root) => walk(root));
  if (contractFiles.length === 0) {
    console.error(
      '[port-shape] no sources under packages/contracts/src — ' +
        'refusing to report a vacuous pass',
    );
    process.exit(2);
  }
  // The module half of that pair was an emptiness test, and emptiness is the
  // one case a moved module tree does not produce (issue #215): `src/apps`
  // survives it, and the three floors below are each satisfied by a single
  // surviving registration or resolution. The floor is per registered module.
  const coverage = await refuseVacuousModulePopulation({
    prefix: '[port-shape]',
    manifestIndexPath: layout.manifestIndexPath,
    files: moduleFiles,
    moduleIdOf: layout.moduleIdOfPath,
  });

  const ports = modulePortsPopulation(layout);
  const input: PortShapeInput = {
    contracts: read(CONTRACTS_SRC, contractFiles, 'contracts/'),
    modules: keyed(moduleFiles, layout.keyOf),
    modulePorts: keyed(ports.files, layout.keyOf),
    hostResidentModules: layout.hostResidentModules,
    unregisteredLedger: PORTS_WITHOUT_A_REGISTRATION,
    unpublishedResolutionLedger: RESOLUTIONS_OF_UNPUBLISHED_NAMES,
    platformOwnedNames: PLATFORM_OWNED_NAMES,
    hostRegisteredPorts: HOST_REGISTERED_PORTS,
    aggregatePortHosts: Object.entries(CUSTOM_FIELD_HOST_BINDINGS).map(([key, binding]) => ({
      key,
      ownerModuleId: binding.ownerModuleId,
      aggregatePort: binding.aggregatePort,
    })),
    aggregatePortLedger: HOSTS_AWAITING_AN_AGGREGATE_PORT,
  };
  const result = checkPortShape(input);

  if (result.portTypes.length === 0) {
    console.error(
      `[port-shape] no published port found in ${contractFiles.length} contract files — ` +
        `the '${PORT_DOC_MARKER}' doc convention changed, and a green here would mean ` +
        `"not looking" rather than "clean"`,
    );
    process.exit(2);
  }

  if (result.registeredNameCount === 0) {
    console.error(
      `[port-shape] the scan of ${moduleFiles.length} module files found no container ` +
        `registration at all — every published port would read as unregistered, so this ` +
        `is "not looking" rather than a result (issue #113)`,
    );
    process.exit(2);
  }

  if (result.publishedContainerCount === 0) {
    console.error(
      `[port-shape] not one of the ${result.portTypes.length} published ports names a ` +
        `container — the '${PORT_DOC_MARKER}' line is what signal 3 compares a consumer's ` +
        `\`lazyPort\` literal against, so every cross-module resolution in the tree would ` +
        `read as unpublished (issue #113)`,
    );
    process.exit(2);
  }

  if (result.lazyPortResolutionCount === 0) {
    console.error(
      `[port-shape] the scan of ${moduleFiles.length} module files found no \`lazyPort\` ` +
        `resolution at all — signal 3's population is empty, which is "not looking" rather ` +
        `than "clean" (issue #113)`,
    );
    process.exit(2);
  }

  if (result.modulePortCount === 0) {
    console.error(
      `[port-shape] the walk of ${ports.files.length} module \`ports/\` files found no ` +
        `published port — D-171.1 widened this check's population to a module's own ` +
        `\`ports/\` directory, and a walk that produces none has turned signal 4 off ` +
        `entirely and reported the resolution ledger's retired entries as stale, which ` +
        `invites deleting the record of a repair that did not happen (issue #113)`,
    );
    process.exit(2);
  }

  if (result.aggregatePortHostCount === 0) {
    console.error(
      '[port-shape] `CUSTOM_FIELD_HOST_BINDINGS` yielded no host — signal 5 has nothing to hold ' +
        'to its aggregate port, which is "not looking" rather than "clean" (issue #113)',
    );
    process.exit(2);
  }

  if (listMode) {
    for (const name of result.portTypes) console.log(`PORT ${name}`);
    console.log('');
  }

  const violations =
    result.findings.length +
    result.nameFindings.length +
    result.staleLedgerEntries.length +
    result.unpublishedResolutions.length +
    result.staleUnpublishedResolutions.length +
    result.declaredElsewhere.length +
    result.aggregatePortFindings.length +
    result.staleAggregatePortEntries.length;
  // What was read, in the shared grammar (issue #244). `files` is both walks —
  // the contracts package and the module tree — and `sites` is the union of the
  // two unit kinds this check judges: the published ports (signals 1 and 2) and
  // the cross-module resolutions (signal 3). Each has a floor of its own above;
  // the union is what the ratchet watches for a silent halving.
  reportReadSize({
    prefix: '[port-shape]',
    files: contractFiles.length + moduleFiles.length + ports.files.length,
    sites: result.portTypes.length + result.lazyPortResolutionCount,
    coverage: [
      coverage,
      // The second author for the half of the population D-171.1 added: a
      // module package's `exports` map declares `./ports` because the generator
      // saw the file, so a walk that stopped finding ports directories
      // disagrees with the manifests in the same run.
      {
        source: 'ports-subpaths',
        expected: ports.packagesDeclaringPorts,
        covered: ports.packagesWalked,
      },
    ],
  });
  console.log(
    `[port-shape] ports=${result.portTypes.length} ` +
      `module-declared-ports=${result.modulePortCount} ` +
      `contract-files=${contractFiles.length} module-files=${moduleFiles.length} ` +
      `module-port-files=${ports.files.length} ` +
      `registered-names=${result.registeredNameCount} ` +
      `published-container-names=${result.publishedContainerCount} ` +
      `lazy-port-resolutions=${result.lazyPortResolutionCount} ` +
      `ledgered-unregistered=${Object.keys(PORTS_WITHOUT_A_REGISTRATION).length} ` +
      `ledgered-unpublished-resolutions=` +
      `${Object.keys(RESOLUTIONS_OF_UNPUBLISHED_NAMES).length} ` +
      `aggregate-hosts=${result.aggregatePortHostCount} ` +
      `ledgered-aggregate-hosts=${Object.keys(HOSTS_AWAITING_AN_AGGREGATE_PORT).length} ` +
      `violations=${violations}`,
  );

  if (result.findings.length > 0) {
    console.error(
      '\nA published port declares an optional method, so a consumer can neither detect it\n' +
        'nor safely call it: `lazyPort`\'s proxy answers every property with a function, and\n' +
        'the forward throws when the provider has none (D-97.3).\n' +
        'Make the method required, or ask a question the provider can always answer — the\n' +
        'freshness guarantee `listForEntityFresh` replaced `publishInvalidate?` with is the\n' +
        'worked example.\n',
    );
    for (const finding of result.findings) {
      console.error(
        `  - ${finding.file}:${finding.line}  ${finding.typeName}.${finding.member}?() ` +
          `[${finding.kind}, port ${finding.portName}]`,
      );
    }
  }

  if (result.nameFindings.length > 0) {
    console.error(
      "\nA published port's doc block names a container that is not the registration\n" +
        '(port-publication.md §1.2). The name is what a consumer copies into\n' +
        "`lazyPort<T>(ctx, 'thatName')`, and nothing else in the tree checks it: an\n" +
        'unregistered name fails at first call, and a name that resolves to the ungated\n' +
        'legacy service does not fail at all — it hands the class across with no\n' +
        '`MODULE_DISABLED` gate, and `tsc` is satisfied by the structural match.\n' +
        'Correct the doc block, or register the name it gives.\n',
    );
    for (const finding of result.nameFindings) {
      const target =
        finding.registered === null
          ? 'registered by nothing'
          : `registered as \`${finding.registered}\``;
      const documented =
        finding.documentedRegistrationKind === null
          ? 'nothing registers it'
          : `that name is a ${finding.documentedRegistrationKind} registration`;
      console.error(
        `  - ${finding.file}:${finding.line}  ${finding.portName} documents ` +
          `\`${finding.documented}\` — ${documented}; the port is ${target} ` +
          `[${finding.kind}]`,
      );
    }
  }

  if (result.unpublishedResolutions.length > 0) {
    console.error(
      '\nA module resolves, cross-module, a container name **no contract publishes**\n' +
        '(D-98.2). The name is the whole of the promise a port makes — `lazyPort<T>` is\n' +
        '`new Proxy({} as T, …)`, so `T` is asserted and nothing compares it to what is\n' +
        'registered. A consumer that copies the owner\'s *class* registration instead of\n' +
        'its published port therefore compiles, and receives the entity.\n' +
        'Either the owner publishes the name — a contract type with a `Container name:`\n' +
        'doc block — or the consumer resolves the published name instead. Both are\n' +
        'ordinary repairs; a ledger entry is for a name that cannot be published, and it\n' +
        'has to say why and what retires it.\n',
    );
    for (const finding of result.unpublishedResolutions) {
      console.error(
        `  - ${finding.file}:${finding.line}  ${finding.moduleId} resolves ` +
          `\`${finding.name}\`, registered by \`${finding.owner}\` and published by no ` +
          `contract [${finding.kind}]`,
      );
    }
  }

  if (result.staleUnpublishedResolutions.length > 0) {
    console.error(
      '\nA `RESOLUTIONS_OF_UNPUBLISHED_NAMES` entry no longer describes the tree: the\n' +
        'site has gone, or the name it resolves is published now. Delete the entry — a\n' +
        'draining ledger that keeps its drained entries stops being a measurement.\n',
    );
    for (const key of result.staleUnpublishedResolutions) console.error(`  - ${key}`);
  }

  if (result.staleLedgerEntries.length > 0) {
    console.error(
      '\nA `PORTS_WITHOUT_A_REGISTRATION` entry no longer describes the tree: the port has\n' +
        'gained a registration, or it is no longer published. Delete the entry.\n',
    );
    for (const portName of result.staleLedgerEntries) console.error(`  - ${portName}`);
  }

  if (result.declaredElsewhere.length > 0) {
    console.error(
      '\nAn interface one module declares is registered by another, which names it at no\n' +
        '`implements` clause (D-171.1). Declaring a port on the consumer side is licensed\n' +
        'only against that condition: `lazyPort<T>` is an unchecked cast and verifies\n' +
        'nothing, so everything `tsc` checks happens on the provider — TS2420 at the\n' +
        '`implements` clause, TS2345 at the explicitly typed `providePort<T>`, whose\n' +
        '`Registration<T> = Resolver<T>` puts `T` in return position. With neither, the\n' +
        'only relation between the two types is the cast, which is D-77`s rejected\n' +
        'alternative and stays refused.\n' +
        'Add the `implements` clause to the class the provider registers.\n',
    );
    for (const finding of result.declaredElsewhere) {
      console.error(
        `  - ${finding.file}:${finding.line}  ${finding.portName} is declared by ` +
          `\`${finding.declaringModule}\` and registered as \`${finding.container}\` by ` +
          `\`${finding.providingModule}\`, which implements it nowhere [${finding.kind}]`,
      );
    }
  }

  if (result.aggregatePortFindings.length > 0) {
    console.error(
      '\nA custom-field host names an aggregate port that is not what the name promises\n' +
        '(`specs/186-aggregate-ports/` FR-014). Its `CUSTOM_FIELD_HOST_BINDINGS` row gives the\n' +
        'container name of the one write port a server-side caller uses for that host, so the\n' +
        'name must be published, registered by the row\'s owner module, and the port must\n' +
        'declare `setCustomFieldValues` (`specs/conventions/module-composition.md` item 2a).\n',
    );
    for (const finding of result.aggregatePortFindings) {
      const by = finding.registeredBy === null ? '' : ` (registered by \`${finding.registeredBy}\`)`;
      console.error(
        `  - ${finding.host}: \`${finding.aggregatePort}\`, owner \`${finding.ownerModuleId}\`${by} [${finding.kind}]`,
      );
    }
  }

  if (result.staleAggregatePortEntries.length > 0) {
    console.error(
      '\nA `HOSTS_AWAITING_AN_AGGREGATE_PORT` entry no longer describes the tree: the host has\n' +
        'its port now, or it is no longer a host. Delete the entry.\n',
    );
    for (const key of result.staleAggregatePortEntries) console.error(`  - ${key}`);
  }

  process.exit(violations > 0 ? 1 : 0);
}

// CLI only — importing this module (the unit self-test does) must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
