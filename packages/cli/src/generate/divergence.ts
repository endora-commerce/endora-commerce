/**
 * The divergence report, rendered for a client's instance
 * (`specs/107-override-report-and-ladder/contracts/divergence-report.md`;
 * `specs/110-instance-repository/contracts/instance-tree.md` §2.2, §2.6).
 *
 * ## Why an instance renders one at all
 *
 * `endora new instance` writes `apps/<deployment>/divergence.ts` and
 * `apps/<deployment>/modules/.gitkeep`, so the tree a client customises in
 * exists from the first minute — and until T138a nothing could describe it. The
 * renderer was `backend/scripts/generate-divergence.ts`, over this repository's
 * module layout, its platform sources and a port→owner map built from module
 * **sources**, none of which an instance has. D-30 asks that *"every override is
 * visible in a generated artefact"*, and for every tree but this one that was
 * a sentence with no implementation behind it.
 *
 * ## The population is the parameter; the derivation is one program (R3.5)
 *
 * Nine kinds, each from one seam of `ModuleContext`, over the deployment's own
 * overlay tree. **That population is identical in the two hosts** — an overlay
 * module is a client's own source in either tree — so every kind an instance
 * records is the kind this repository records, derived by the same
 * `deriveDivergence`.
 *
 * ## What is genuinely narrower, and where the artefact says so
 *
 * Attribution, in one place. This repository's owner map has three sources —
 * module sources, a composition root's bridging table, and installed packages —
 * and an instance has the third alone: every module is an installed package and
 * `composeApp` is the platform's, so a name the platform registers on a module's
 * behalf is reported as a composition root's rather than as that module's. That
 * is true of the instance and is simply less specific than ours, and it is
 * written into the report's own `boundary.notRecorded`
 * (`lib/divergence-artefacts.ts`' `INSTANCE_BOUNDARY_NOTES`) rather than left for
 * a client to discover by reading a report with a silent hole in it.
 *
 * ## What the installed packages' manifests supply (issue #2549)
 *
 * Four inputs of the analysis are facts about **declarations**, not about
 * registrations: who declares each policy point and with which combiner, which
 * modules are core, who declares each hookable action, and who declares each
 * field set. This repository reads them out of the generated manifest index;
 * an instance reads them out of each installed package's published manifest,
 * imported through the package's own `.` export — the import this command
 * already makes for palette coverage and the admin forms, so it executes no
 * code the run did not already execute. Without them every overlay
 * `policyContributions` entry was `unowned-policy-point`, an error that failed
 * `endora generate` and the admin build over a participant the composed
 * instance evaluates. A manifest that will not import stops the run and is
 * named: a package read as declaring nothing would turn every contribution to
 * its points into a finding about the tree.
 *
 * Two differences in the artefact **set** rather than in what a report records,
 * both of them deliberate:
 *
 *  - **markdown and JSON, never a typed TS module.** The `.ts` rendering's two
 *    readers here are a program and `overlay:check`'s byte-comparison; an
 *    instance has no check estate (`instance-tree.md` §2.5) and the emitted
 *    module imports `DivergenceReport` by a **relative** path, which
 *    `backend/src/overlay/types.ts` carries and an instance has no equivalent
 *    of. A bare specifier there would be the one generated artefact whose import
 *    depends on the client's dependency graph, which is the state that file's own
 *    header exists to refuse. JSON is the machine shape with no import at all.
 *  - **no bare-core rendering.** This repository renders one because `DEPLOYMENT`
 *    is legitimately unset here; an instance is scaffolded with exactly one
 *    deployment and every build composes it, so a bare-core report would describe
 *    a build the client never makes.
 *
 * ## It is committed, unlike the other three artefacts this command writes
 *
 * §1 of the report contract is the predicate: *an artefact is committed when its
 * content is a fact about the tree, and resolved at runtime when it is a fact
 * about the process*. A deployment's overlay modules and what they decorate are
 * facts about the client's own tree, visible in the merge request that creates
 * them — which is the whole reason the report is worth having. So this pair is
 * not `.gitignore`d and the header does not tell a reader not to commit it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  instanceComposition,
  INSTANCE_BOUNDARY_NOTES,
  overlaySourcesUnder,
  overlayTreeSpellsASeamCall,
  readDivergenceDeclaration,
  renderDivergenceArtefacts,
  unreadableCompositionReason,
  withOverlayRegistrationOwners,
  EMPTY_DECLARATION,
  type DivergenceRendering,
} from '../lib/divergence-artefacts.js';
import type { PolicyCombiner } from '@endora-commerce/contracts';

import { divergenceRefusal, selfContradictingSubjects } from '../lib/divergence.js';
import {
  publishedManifestEntryOf,
  scanInstalledPlatformPackage,
  type ModulePackage,
} from '../lib/module-packages.js';

/** Raised when this half has an input it could not read — the caller's exit 2. */
export class DivergenceHostError extends Error {
  override readonly name = 'DivergenceHostError';
}

/** What the installed packages' manifests declare, as the analysis takes it. */
export interface InstalledManifestDeclarations {
  /** Policy point id → the module that declares it and its combiner (188 FR-016). */
  readonly policyPoints: ReadonlyMap<string, { readonly owner: string; readonly combiner: PolicyCombiner }>;
  /** The module ids whose origin the boot computes as `core` (189 `module-origin.md` §2). */
  readonly coreModules: ReadonlySet<string>;
  /** Hookable action → the module that declares it (176). */
  readonly actionOwners: ReadonlyMap<string, string>;
  /** Field-set id → the module that declares it (193). */
  readonly fieldSetOwners: ReadonlyMap<string, string>;
}

interface DeclaringManifest {
  readonly policyPoints?: ReadonlyArray<{ readonly id?: unknown; readonly combiner?: unknown }>;
  readonly hookableActions?: ReadonlyArray<{ readonly action?: unknown }>;
  readonly fieldSets?: ReadonlyArray<{ readonly id?: unknown }>;
}

const COMBINERS: ReadonlySet<string> = new Set<PolicyCombiner>(['chain', 'commutative']);

/**
 * Each installed package's published manifest, read for the four declarations
 * the analysis attributes against — the instance's equivalent of what
 * `backend/scripts/generate-divergence.ts` reads out of `DISCOVERED_MANIFESTS`.
 *
 * `firstParty` holds this release's first-party module packages as
 * `<package name>\0<module id>`, as `endora generate` reads them from its own
 * release index: a package is `core` exactly when its pair is there, which is
 * the boot's own question (`not-a-package` is refused for any other origin
 * than `package`). An index the caller could not read is the empty set, which
 * makes no package core — the boot answers from the platform's own list, and
 * this report is then only less strict than the boot, never stricter.
 */
export async function installedManifestDeclarations(
  packages: readonly ModulePackage[],
  firstParty: ReadonlySet<string> = new Set(),
): Promise<InstalledManifestDeclarations> {
  const policyPoints = new Map<string, { owner: string; combiner: PolicyCombiner }>();
  const coreModules = new Set<string>();
  const actionOwners = new Map<string, string>();
  const fieldSetOwners = new Map<string, string>();
  const unreadable: string[] = [];
  for (const pkg of packages) {
    if (firstParty.has(`${pkg.name}\0${pkg.moduleId}`)) coreModules.add(pkg.moduleId);
    let manifest: DeclaringManifest;
    try {
      const { manifestPath } = publishedManifestEntryOf(pkg);
      const loaded = (await import(pathToFileURL(manifestPath).href)) as { manifest?: DeclaringManifest };
      manifest = loaded.manifest ?? {};
    } catch (error: unknown) {
      unreadable.push(`${pkg.name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const point of manifest.policyPoints ?? []) {
      if (typeof point.id !== 'string' || typeof point.combiner !== 'string' || !COMBINERS.has(point.combiner)) continue;
      policyPoints.set(point.id, { owner: pkg.moduleId, combiner: point.combiner as PolicyCombiner });
    }
    for (const declaration of manifest.hookableActions ?? []) {
      if (typeof declaration.action === 'string') actionOwners.set(declaration.action, pkg.moduleId);
    }
    for (const set of manifest.fieldSets ?? []) {
      if (typeof set.id === 'string') fieldSetOwners.set(set.id, pkg.moduleId);
    }
  }
  if (unreadable.length > 0) {
    throw new DivergenceHostError(
      `${String(unreadable.length)} installed module package(s) publish a manifest this run could ` +
        'not import, so the policy points, hookable actions and field sets they declare are in no ' +
        'map, and every overlay contribution to one of them would be reported as owned by nobody — ' +
        `${unreadable.join('; ')}. Rebuild or reinstall the package and try again.`,
    );
  }
  return { policyPoints, coreModules, actionOwners, fieldSetOwners };
}

/** The "do not edit" header an instance's rendered report carries. */
export const INSTANCE_DIVERGENCE_MARKDOWN_HEADER = [
  '<!-- AUTO-GENERATED by `endora generate` — DO NOT EDIT. -->',
  '<!-- It is derived from this deployment’s own `modules/` tree and its `divergence.ts`, -->',
  '<!-- so it is a fact about your repository: commit it, and read the diff. -->',
];

/** Sorted directory names directly under a root; `[]` when there is none. */
function directoriesUnder(root: string): readonly string[] {
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Every deployment in an instance — one directory under `<root>/apps/`. */
export function instanceDeployments(root: string): readonly string[] {
  return directoriesUnder(join(root, 'apps'));
}

/**
 * The deployment's declaration file on disk, or `null`.
 *
 * `.ts` before `.js`, which is the opposite of the platform's own resolution
 * order and is right for this reader: the platform resolves what it is about to
 * **execute**, where a stray source beside a build is the wrong answer, and this
 * reads what the client **wrote**.
 */
function declarationPathFor(root: string, deployment: string): string | null {
  for (const extension of ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs']) {
    const candidate = join(root, 'apps', deployment, `divergence.${extension}`);
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * The module ids **every** deployment of this instance declares in its
 * `omittedModules` — the modules the platform will not ask any build of this
 * tree to ship.
 *
 * Every, because the platform reads the declaration of the deployment it is
 * composing: a module one deployment omits and another does not is a module
 * the other one needs. A declaration this run cannot read omits nothing here,
 * so its modules still count as needed — a module declared and not needed is a
 * package installed for nothing, and the reverse is a boot that refuses.
 */
export function omittedByEveryDeployment(root: string): ReadonlySet<string> {
  const perDeployment: ReadonlySet<string>[] = [];
  for (const deployment of instanceDeployments(root)) {
    const path = declarationPathFor(root, deployment);
    let omitted = new Set<string>();
    if (path !== null) {
      try {
        omitted = new Set(
          readDivergenceDeclaration(readFileSync(path, 'utf8'), path).declaration.omittedModules.map(
            (entry) => entry.moduleId,
          ),
        );
      } catch {
        // Unread: it omits nothing, which is the side that cannot fail a boot.
      }
    }
    perDeployment.push(omitted);
  }
  const [first, ...rest] = perDeployment;
  return new Set([...(first ?? [])].filter((id) => rest.every((omitted) => omitted.has(id))));
}

/** One deployment's rendered pair, and what the run could not read producing it. */
export interface InstanceDivergence {
  readonly deployment: string;
  readonly renderings: readonly DivergenceRendering[];
  readonly overlayModules: readonly string[];
  readonly entries: number;
  /** Findings the derivation raised — `check:divergence`'s subject, printed here. */
  readonly findings: ReadonlyArray<{
    readonly kind: string;
    readonly where: string;
    readonly detail: string;
    /** Absent means an error; `'warning'` is printed and refuses nothing (189 FR-051). */
    readonly severity?: 'error' | 'warning';
  }>;
  /** Declaration fields this run could not resolve to literals, each named. */
  readonly unresolvedDeclaration: readonly string[];
}

/**
 * Render one report per deployment this instance holds.
 *
 * A tree with no `apps/` directory at all is the empty list rather than a
 * refusal: an instance scaffolded and not yet customised is a supported state,
 * and the caller names it as an omission the way it names an absent admin
 * member.
 */
export async function renderInstanceDivergence(input: {
  readonly root: string;
  readonly packages: readonly ModulePackage[];
  /** As {@link installedManifestDeclarations} reads it; absent makes no package core. */
  readonly firstParty?: ReadonlySet<string>;
}): Promise<readonly InstanceDivergence[]> {
  const deployments = instanceDeployments(input.root);
  if (deployments.length === 0) return [];

  const platform = scanInstalledPlatformPackage(input.root);
  if (platform === null) {
    throw new DivergenceHostError(
      `no installed package in ${join(input.root, 'node_modules')} declares ` +
        '`endora.type: "platform"`, so the composition this deployment diverges *from* cannot ' +
        'be read: no container name has an owner, no endpoint has a route, and ' +
        "`ModuleContext`'s own members — the list every seam is classified against — are " +
        'unknown. A report derived from that would record every decoration as owned by nobody ' +
        'and classify no seam at all. Run `pnpm install` first.',
    );
  }

  const scan = instanceComposition({ packages: input.packages, platform });
  const unreadable = unreadableCompositionReason(scan);
  if (unreadable !== null) throw new DivergenceHostError(unreadable);
  if (scan.environment.seams.length === 0) {
    throw new DivergenceHostError(
      `${platform.name} publishes no file declaring the \`ModuleContext\` interface beside its ` +
        '`./kernel` entry point, so there is nothing to classify this deployment’s seams ' +
        'against. Every seam would be recorded with no rung and the `unclassified-seam` ' +
        'finding could never fire, which is a finding about this run dressed as a clean tree.',
    );
  }

  // Once per run, like the scan: what the installed packages declare does not
  // change between deployments.
  const declared = await installedManifestDeclarations(input.packages, input.firstParty);

  // Every committed report on disk, read from the directories rather than from
  // the deployments the walk found: refusal 1's whole subject is the state in
  // which those two disagree. In an instance it cannot fire — a client's report
  // lives at `apps/<d>/divergence.generated.md`, inside the directory
  // `instanceDeployments` counts, so an artefact implies its deployment — and
  // the input is supplied truthfully anyway rather than stubbed, because a
  // layout change is exactly the thing that would make a stub wrong in silence.
  const committedDeploymentArtefacts = deployments.filter((deployment) =>
    existsSync(join(input.root, 'apps', deployment, 'divergence.generated.md')),
  );

  return deployments.map((deployment) => {
    const overlayRoot = join(input.root, 'apps', deployment, 'modules');
    const overlayModules = directoriesUnder(overlayRoot);
    const sources = overlaySourcesUnder(overlayRoot, overlayModules, input.root);
    // FR-005/FR-006/FR-007 — the deployment's own registrations, merged per
    // deployment because the overlay set is per deployment while the scan is not.
    const environment = withOverlayRegistrationOwners(scan.environment, sources);

    const declarationPath = declarationPathFor(input.root, deployment);
    const reading =
      declarationPath === null
        ? { declaration: EMPTY_DECLARATION, unresolved: [] as readonly string[] }
        : readDivergenceDeclaration(readFileSync(declarationPath, 'utf8'), declarationPath);

    const base = join(input.root, 'apps', deployment, 'divergence.generated');
    const { result, renderings } = renderDivergenceArtefacts(
      {
        deployment,
        overlayRoot: relative(input.root, overlayRoot).split(sep).join('/'),
        overlayModules,
        sources,
        routes: environment.routes,
        owners: environment.owners,
        rootSupplied: environment.rootSupplied,
        declaration: reading.declaration,
        seams: environment.seams,
        policyPoints: declared.policyPoints,
        coreModules: declared.coreModules,
        actionOwners: declared.actionOwners,
        fieldSetOwners: declared.fieldSetOwners,
        hostNotRecorded: INSTANCE_BOUNDARY_NOTES,
        // The file this run really read, relative to the client's own root. A
        // finding's job is to send somebody to a file, and the default is this
        // repository's `backend/src/apps/<d>/divergence.ts`, which no instance has.
        declarationPath:
          declarationPath === null
            ? join('apps', deployment, 'divergence.ts')
            : relative(input.root, declarationPath).split(sep).join('/'),
      },
      [
        {
          rendering: 'markdown',
          outputPath: `${base}.md`,
          header: INSTANCE_DIVERGENCE_MARKDOWN_HEADER,
          label: `the divergence report for \`${deployment}\``,
        },
        {
          rendering: 'json',
          outputPath: `${base}.json`,
          label: `the divergence report for \`${deployment}\`, as data`,
        },
      ],
    );

    // FR-008 — the refusals, evaluated here because `divergenceRefusal` lives in
    // the shared library and had exactly one caller: `backend/scripts/check-divergence.ts`,
    // which an instance does not have. Every input it needs is in hand, so an
    // instance was the one host that could print a vacuous pass with nothing to
    // stop it — the state refusal 3 exists for, reached by a client writing
    // JavaScript. A refusal is an input this run could not read, which is
    // `DivergenceHostError`'s class and the caller's exit 2, never exit 1.
    const refusal = divergenceRefusal({
      deployments,
      committedDeploymentArtefacts,
      sites: result.sites.length,
      overlaySpellsASeamCall: overlayTreeSpellsASeamCall(sources),
      ownersResolved: environment.owners.size,
      // The platform's declared `ModuleContext` members. The rung table itself
      // is a constant this package ships, so the input that can genuinely be
      // zero in an instance is the member list — and a zero is already refused
      // above, with a message naming the platform package. Passing the real
      // number keeps the predicate answering over what this run read rather
      // than over a stub that cannot go wrong.
      seamsClassified: environment.seams.length,
      selfContradictingSubjects: selfContradictingSubjects(result),
    });
    if (refusal !== null) {
      throw new DivergenceHostError(
        `the divergence report for \`${deployment}\` was refused rather than rendered ` +
          `[${refusal.kind}]: ${refusal.message}`,
      );
    }

    return {
      deployment,
      renderings,
      overlayModules,
      entries: result.report.entries.length,
      findings: result.findings.map((finding) => ({
        kind: finding.kind,
        where: finding.where,
        detail: finding.detail,
        ...(finding.severity === undefined ? {} : { severity: finding.severity }),
      })),
      unresolvedDeclaration: reading.unresolved,
    };
  });
}
