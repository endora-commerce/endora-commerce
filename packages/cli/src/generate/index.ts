/**
 * `endora generate` — the artefacts an instance builds from and commits none of
 * (`contracts/instance-repository.md` R3.2, `contracts/instance-tree.md` §2.6).
 *
 * ## Why the command exists
 *
 * An instance's admin project holds six files and imports two it does not have:
 * the contribution registry `main.tsx` hands the shell, and the stylesheet
 * enumeration `index.css` imports. Both are **facts about the process** — which
 * packages this client installed — so R3.1 says they are resolved at build time
 * and never committed, and R3.2 says Vite and Tailwind are static, so they have
 * to exist as files before either runs.
 *
 * Until this command existed the renderer lived in `backend/scripts`, which no
 * client can reach: the file manifest §2.4 writes was a tree that could not be
 * built. The renderer is `../lib/admin-artefacts.js`' now and is the **same**
 * program `composer:generate` runs over this repository's workspace members —
 * R3.5's *"one generator, one derivation … never a second implementation"*.
 *
 * ## It reports what it excluded (R8.2)
 *
 * A `link:`, a `file:` and a workspace member are invisible to the platform's
 * runtime discovery by design (§8 R8.1), and these artefacts apply the same
 * rule because they must: *"an admin registry naming a module the backend will
 * not compose is a nav entry that 404s"*. So every exclusion is printed with the
 * package name and the real path it resolved to. A module that is simply not
 * there is indistinguishable from a module nobody installed, and a client whose
 * screen never appeared has nothing to read.
 *
 * ## It declares a release module an installed one needs, before rendering
 *
 * The one thing this command writes outside its artefacts: the root
 * `package.json` entry, and the `pnpm install` behind it, for a module an
 * installed module names in its manifest and this instance does not have — when
 * this CLI's release publishes a package carrying it. `endora upgrade` runs the
 * previous release's CLI, so a module a release makes required cannot be
 * declared there; the upgrade's `setup` runs this command from the release just
 * installed, which is where it can (`./release-modules.ts`). Every later `setup`
 * repairs the same state however it arose, and a run with nothing missing
 * writes nothing and spawns nothing.
 *
 * ## Exit codes are `cli-surface.md` §2's, unchanged
 *
 * **0** it did what it was asked, **1** a refusal the operator can act on, **2**
 * an input it could not read. An instance with no admin member is **1** and
 * names the remedy; a directory that is no workspace at all is **2**, because a
 * run that could not find the tree it was pointed at has said nothing.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { INSTALL_AFTER_CHANGE, INSTALL_AFTER_CHANGE_COMMAND } from '../lib/pnpm-install.js';
import {
  adminRegistryOutputPathIn,
  collectAdminContributions,
  collectBlockStylesheets,
  collectTailwindSources,
  emitAdminRegistry,
  emitTailwindRegistry,
  tailwindRegistryOutputPathIn,
} from '../lib/admin-artefacts.js';
import { AdminLayoutUnresolvableError } from '../lib/admin-surfaces.js';
import {
  collectEntityIndexEntries,
  collectOverlayEntityIndexEntries,
  emitEntityIndex,
  entityIndexOutputPathIn,
} from '../lib/entity-index-artefact.js';
import {
  collectDocsIntoSiteFrom,
  docsRegistryOf,
  installedDocsModules,
  renderDocsSidebarFrom,
  renderModuleMapFrom,
  renderModuleReferencesFrom,
  type DocsCollection,
} from '../lib/docs-artefacts.js';
import { DocsLayoutUnresolvableError, resolveDocsLayout } from '../lib/module-docs.js';
import {
  scanInstalledModulePackages,
  type SkippedInstalledPackage,
} from '../lib/module-packages.js';
import {
  DIVERGENCE_REMEDIES,
  isDivergenceError,
  type DivergenceFindingKind,
} from '../lib/divergence.js';
import { commandMiddlewareDeclarationsIn } from '../lib/command-middleware-declarations.js';
import {
  analyzeOverlayBoundary,
  OVERLAY_BOUNDARY_CLAUSES,
  overlayBoundaryInputUnder,
  type OverlayBoundaryClause,
  type OverlayBoundaryFinding,
} from '../lib/overlay-boundary.js';
import {
  movableVersion,
  ownReleaseIndexPath,
  parseReleaseIndex,
  rewriteRange,
  type ReleaseIndex,
  type ReleaseIndexEntry,
} from '../lib/release-index.js';
import { InstanceHostError } from '../new-instance/host.js';
import { overlayMergeLines, overlayMergeWarnings, type OverlayMergeWarning } from './merge-participation.js';
import { adminFormsLines, adminFormsSection, instanceAdminForms, type AdminFormsJudgement } from './admin-forms.js';
import {
  instancePaletteCoverage,
  OverlayAdminInputError,
  paletteRefusal,
  paletteReport,
  renderInstanceOverlayAdmin,
  type DeploymentPaletteCoverage,
} from './overlay-admin.js';
import { declaredDeployment, directoriesUnder, resolveDeployment } from '../new-module/overlay.js';
import { ScaffoldInputError } from '../new-module/spec.js';
import {
  renderInstanceDivergence,
  DivergenceHostError,
  type InstanceDivergence,
} from './divergence.js';
import {
  insertDependency,
  missingReleaseModules,
  type ReleaseModuleNeed,
} from './release-modules.js';

/** A refusal the operator can act on — exit 1. */
export class GenerateInputError extends Error {
  override readonly name = 'GenerateInputError';
}

/** An input this run could not read — exit 2. */
export class GenerateHostError extends Error {
  override readonly name = 'GenerateHostError';
}

export interface GenerateOptions {
  /** Where the run was invoked. The instance root is found upwards from here. */
  readonly cwd?: string | undefined;
  /** Report what would be written, and write nothing. */
  readonly dryRun?: boolean | undefined;
  /** The release index naming the release's packages. Defaults to this CLI's own. */
  readonly releaseIndexFile?: string | undefined;
  /** How a step runs. Defaults to spawning it with the terminal inherited. */
  readonly run?: ((step: GenerateStep) => Promise<number>) | undefined;
  /** Where a line goes before a step runs, so its output has a heading. */
  readonly echo?: ((line: string) => void) | undefined;
}

/** One command this run runs. Data, so a test asserts the list rather than a shell. */
export interface GenerateStep {
  /** What is printed before it runs — what a person types. */
  readonly command: string;
  readonly bin: string;
  readonly argv: readonly string[];
  readonly cwd: string;
}

export type { ReleaseModuleNeed };

/** A release module this run declared in the root `package.json`. */
export interface DeclaredReleaseModule {
  readonly packageName: string;
  /** The range it is declared at — the platform's, operator kept. */
  readonly spec: string;
  readonly moduleId: string;
  readonly neededBy: readonly ReleaseModuleNeed[];
  /** False when the manifest already named it and only its install was missing. */
  readonly written: boolean;
}

/** A module an installed one needs that no package of this release carries. */
export interface UnlistedReleaseModule {
  readonly moduleId: string;
  readonly neededBy: readonly ReleaseModuleNeed[];
}

/** One artefact this run rendered. */
export interface GeneratedArtefact {
  /** Absolute. */
  readonly path: string;
  readonly content: string;
  /** What it is, for the line the command prints. */
  readonly label: string;
}

export interface GenerateResult {
  /** The workspace root this run rendered for. */
  readonly root: string;
  readonly artefacts: readonly GeneratedArtefact[];
  /** How many installed module packages the population held. */
  readonly modules: number;
  /** R8.2 — every candidate the discovery excluded, with its reason. */
  readonly excluded: readonly SkippedInstalledPackage[];
  /**
   * A member this instance does not have, and therefore an artefact family this
   * run did not render — named rather than silently skipped.
   *
   * `instance-tree.md` §2.4's own reasoning: *"a client who does not know they
   * have no operator interface spends their first hour looking for one"*. The
   * same holds for a documentation site, and the member is legitimately absent
   * — `endora new instance` omits either one when the packages it is mounted on
   * do not resolve.
   *
   * It names one part of an artefact as well: the overlay entities the test entity
   * index leaves out when no deployment is selected (issue #1944).
   */
  readonly omitted: readonly string[];
  /** What the documentation copy step did, or `null` when there is no site. */
  readonly collected: DocsCollection | null;
  /**
   * Reference pages this run removed because no installed module renders them
   * any more — the category's half of {@link GenerateResult.collected}.
   */
  readonly swept: readonly string[];
  /**
   * One divergence report per deployment this instance holds
   * (`specs/107-override-report-and-ladder/contracts/divergence-report.md`).
   *
   * **Unlike the other three families these are committed**, and the predicate
   * that decides it is §1's: an artefact is committed when its content is a fact
   * about the tree. Which packages a client installed is a fact about the
   * install; what their own overlay modules decorate is a fact about their
   * repository, and it is only worth having because it turns up in the merge
   * request that creates it.
   */
  readonly divergence: readonly InstanceDivergence[];
  /**
   * Every import between two overlay modules that is not the sanctioned one
   * (`specs/190-overlay-full-modules/contracts/overlay-ports.md` §2), over every
   * deployment on disk — the analysis `check:module-boundary` runs in the platform
   * repository. Reported, and the run exits 1 after writing, as for a divergence
   * finding.
   */
  readonly overlayBoundary: readonly OverlayBoundaryFinding[];
  /**
   * Every Organization or Project reference of an overlay module that its
   * `merge.participates` does not declare (issue #1984). Warnings: printed,
   * and the run still exits 0.
   */
  readonly overlayMerge: readonly OverlayMergeWarning[];
  /**
   * The release modules this run declared (or, on a dry run, would declare)
   * because an installed module needs them — see the file header.
   */
  readonly declared: readonly DeclaredReleaseModule[];
  /**
   * Modules an installed one needs that this run had no package for. Left
   * alone and named: the boot refuses over them, with the module that asked.
   */
  readonly unlisted: readonly UnlistedReleaseModule[];
  /** Why this CLI's release index could not be read, when a needed module sent this run to it. */
  readonly releaseIndexError: string | null;
  /**
   * Installed packages that are not this release's first-party module packages
   * and declare `admit` command middleware (`specs/189-command-middleware/`
   * D-296.3, FR-004). The boot refuses each with `CommandMiddlewareOriginError`;
   * this is the same refusal before boot. Reported, and the run exits 1 after
   * writing.
   */
  readonly packageAdmit: readonly PackageAdmitFinding[];
  /**
   * Palette coverage of every deployment's overlay admin layers
   * (`specs/190-overlay-full-modules/` FR-085). Empty with no admin member.
   */
  readonly palette: readonly DeploymentPaletteCoverage[];
  /**
   * The admin registries of a deployment no longer under `apps/`, absolute: removed,
   * or on a dry run to be removed (issue #1959).
   */
  readonly orphanRegistries: readonly string[];
  /**
   * The admin-forms analysis over the installed packages and each deployment's
   * overlay modules (`specs/193-admin-form-extensions/` FR-012). Empty with no
   * admin member: a slot or a form is an admin surface.
   */
  readonly adminForms: readonly AdminFormsJudgement[];
  readonly dryRun: boolean;
}

/** One installed package declaring `admit` middleware it may not contribute. */
export interface PackageAdmitFinding {
  readonly moduleId: string;
  readonly packageName: string;
  /** The ids of its `admit` declarations. */
  readonly middleware: readonly string[];
}

/**
 * The instance root: the nearest directory above `from` holding a
 * `pnpm-workspace.yaml`.
 *
 * Upwards, so the command works from the admin member as well as from the root
 * — `pnpm -C admin run generate` runs it with the member as its working
 * directory, and a client typing it in the directory they are editing is the
 * ordinary case.
 */
export function findInstanceRoot(from: string): string | null {
  let current = resolve(from);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** The deployment this instance composes, or `null` when nothing selects one. */
function selectedDeploymentOf(root: string): string | null {
  try {
    return resolveDeployment({ root }).deployment;
  } catch (error: unknown) {
    if (error instanceof ScaffoldInputError) return null;
    throw error;
  }
}

/**
 * The `omitted` line for the overlay entities a run with no selected deployment
 * leaves out of the test entity index, or `null` when it leaves out none (issue
 * #1944).
 *
 * Every deployment on disk is unselected then, and each one holding an overlay
 * module that owns a table is named with those modules: they are what a test
 * importing the index will not find. A deployment none of whose modules owns a
 * table loses nothing and is not named. The run still renders the index — refusing
 * would break the one-command flow of an instance that uses no overlay — so this is
 * a notice, not a finding.
 */
function skippedOverlayEntitiesNotice(root: string, indexPath: string): string | null {
  const skipped = directoriesUnder(join(root, 'apps'))
    .map((deployment) => ({
      deployment,
      modules: collectOverlayEntityIndexEntries(root, deployment, indexPath).map((entry) => entry.moduleId),
    }))
    .filter((entry) => entry.modules.length > 0);
  if (skipped.length === 0) return null;
  const declared = declaredDeployment(root);
  const why =
    declared !== null
      ? `its .env sets DEPLOYMENT=${declared}, and there is no apps/${declared}/`
      : `this instance holds ${String(directoriesUnder(join(root, 'apps')).length)} deployments and ` +
        `its .env sets no DEPLOYMENT`;
  return (
    `the overlay entities of ${skipped
      .map((entry) => `${entry.deployment} (${entry.modules.join(', ')})`)
      .join(', ')} from the test entity index — ${why}, so no deployment is selected and the ` +
    `index names no overlay module. Set DEPLOYMENT=<one of them> in .env, and the index names ` +
    `that deployment's overlay entities`
  );
}

/**
 * Render the instance's build artefacts, and write them unless this is a dry
 * run.
 *
 * Every artefact is rendered **before** any is written, in `new instance`'s own
 * discipline (R5.2): a half-written pair is a bundle that names modules the
 * stylesheet did not scan, which is the silent failure
 * `admin-stylesheet-composition.md` exists to remove.
 */
export async function runGenerate(options: GenerateOptions = {}): Promise<GenerateResult> {
  const cwd = options.cwd ?? process.cwd();
  const root = findInstanceRoot(cwd);
  if (root === null) {
    throw new GenerateHostError(
      `no \`pnpm-workspace.yaml\` above ${cwd}, so there is no instance to render artefacts ` +
        `for. This command renders the files an instance's admin project and documentation ` +
        `site are built from; run it inside the tree \`endora new instance\` wrote.`,
    );
  }

  let scan = scanInstalledModulePackages(root);
  if (scan.root === null) {
    throw new GenerateHostError(
      `${join(root, 'node_modules')} is not there, so which modules this instance installed ` +
        `cannot be read and the artefacts would name none. Run \`pnpm install\` first — an ` +
        `empty registry is a bundle with no screens in it, rendered without an error.`,
    );
  }

  // After the refusals above and before anything is rendered, so the artefacts
  // name the module this step installs.
  const release = await declareReleaseModules(root, scan, options);
  scan = release.scan;

  const artefacts: GeneratedArtefact[] = [];
  const omitted: string[] = [];

  // --- the admin project's two (§2.6) --------------------------------------
  //
  // The project is found through the `"@/*"` tsconfig alias, exactly as every
  // other admin derivation in this estate finds it. A workspace with no such
  // member is an instance with no admin project, which is an **omission** and
  // not a refusal: `endora new instance` writes one only when the shell and the
  // design system resolve, so a headless instance is a tree this command must
  // still be able to serve.
  let palette: readonly DeploymentPaletteCoverage[] = [];
  let orphanRegistries: readonly string[] = [];
  let adminForms: readonly AdminFormsJudgement[] = [];
  try {
    const contributions = collectAdminContributions(scan.packages);
    const sources = collectTailwindSources(root, scan.packages);
    // One registry per deployment under `apps/`, and bare core's — the admin
    // build selects one (`specs/190-overlay-full-modules/` FR-080, FR-082).
    let overlayAdmin: ReturnType<typeof renderInstanceOverlayAdmin>;
    try {
      overlayAdmin = renderInstanceOverlayAdmin(root, GENERATED_REGISTRY_HEADER);
    } catch (error: unknown) {
      if (error instanceof OverlayAdminInputError) throw new GenerateInputError(error.message);
      throw error;
    }
    orphanRegistries = overlayAdmin.orphans;
    palette = await instancePaletteCoverage(root, scan.packages);
    adminForms = await instanceAdminForms(root, scan.packages, firstPartyModulePairs(options));
    artefacts.push(
      {
        path: adminRegistryOutputPathIn(root),
        content: emitAdminRegistry(contributions, GENERATED_REGISTRY_HEADER),
        label: `the admin contribution registry (${String(contributions.length)} module(s))`,
      },
      {
        path: tailwindRegistryOutputPathIn(root),
        content: emitTailwindRegistry(
          sources,
          GENERATED_STYLESHEET_HEADER,
          collectBlockStylesheets(root),
          overlayAdmin.sources,
        ),
        label: `the admin stylesheet enumeration (${String(sources.length)} package(s))`,
      },
      ...overlayAdmin.registries,
    );
  } catch (error: unknown) {
    if (!(error instanceof AdminLayoutUnresolvableError)) throw error;
    omitted.push(
      `the admin project's two artefacts — ${error.message}. They land in the source root of ` +
        `the workspace member declaring the \`"@/*"\` path its tsconfig carries, so an instance ` +
        `scaffolded without an admin member has nothing here to write`,
    );
  }

  // --- the documentation site's (§2.6, feature 100) -------------------------
  //
  // The site is found by the workspace member holding a Docusaurus
  // configuration — the same derivation `check:module-docs` and
  // `composer:generate` share — and the population is the packages above, so a
  // navigation names exactly the modules this client installed. Same omission
  // discipline as the admin half.
  let collected: DocsCollection | null = null;
  let swept: readonly string[] = [];
  try {
    const layout = resolveDocsLayout(root);
    const registry = docsRegistryOf(layout, installedDocsModules(scan.packages), scan.packages);
    artefacts.push(
      {
        path: renderDocsSidebarFrom(registry, INSTANCE_DOCS_HEADER).outputPath,
        content: renderDocsSidebarFrom(registry, INSTANCE_DOCS_HEADER).content,
        label: `the documentation navigation (${String(registry.entries.length)} module(s))`,
      },
      {
        path: renderModuleMapFrom(registry, INSTANCE_DOCS_PAGE_HEADER).outputPath,
        content: renderModuleMapFrom(registry, INSTANCE_DOCS_PAGE_HEADER).content,
        label: 'the module map',
      },
    );
    // `stray: 'sweep'` because in an instance this category is generated and
    // git-ignored: a module the client uninstalled would otherwise leave a page
    // that refuses every subsequent run, with a remedy (`git rm`) naming a tool
    // the file is not under.
    const references = await renderModuleReferencesFrom(registry, {
      header: INSTANCE_DOCS_PAGE_HEADER,
      stray: options.dryRun === true ? 'report' : 'sweep',
    });
    for (const page of references.pages) {
      artefacts.push({ path: page.outputPath, content: page.content, label: page.label });
    }
    swept = references.swept;
    // The copies are a filesystem operation rather than a rendered artefact —
    // a module's page is copied verbatim, byte for byte — so it is not in the
    // list above and is skipped on a dry run with everything else.
    if (options.dryRun !== true) collected = collectDocsIntoSiteFrom(registry);
  } catch (error: unknown) {
    if (!(error instanceof DocsLayoutUnresolvableError)) throw error;
    omitted.push(
      `the documentation site's artefacts — ${error.message}. The site is the workspace member ` +
        `holding a Docusaurus configuration; an instance scaffolded without one has nothing ` +
        `here to write`,
    );
  }

  // --- the entity index (§2.6, feature 109 T065) ----------------------------
  //
  // Last of the `.gitignore`d three-become-four, and the only one that belongs
  // to **no member**: its consumer is a test, and a test is not a member of a
  // client's workspace. So it is rendered whenever this host installed a module
  // at all, with no omission branch above it to fall into — there is no
  // directory it needs and nothing about it that can be absent.
  //
  // **Why every instance gets it, including one that runs no test.** The
  // population is *which modules this host installed*, which is §2.6's own
  // predicate for a generated artefact, and it is the one fact
  // `@endora-commerce/test-kit` may not know (109 R2.2, FR-001). A client who
  // writes no test never imports the file and it is git-ignored, so the cost is
  // one small file; the alternative is a flag nobody asked for, and a repository
  // built on published packages — `specs/134-paid-module-extraction/` T018's
  // host is the first — could write no server-bound test at all without it.
  //
  // The selected deployment's overlay modules join it (`specs/190-overlay-full-modules/`
  // T104, FR-058): one of them may own a table since D-297. *Selected* is what
  // `endora new module` means by it — `.env`'s `DEPLOYMENT`, else the one
  // directory under `apps/` — and with no answer the index names no overlay,
  // which is the instance composing none. What that leaves out is named as an
  // omission rather than skipped in silence (issue #1944).
  const deployment = selectedDeploymentOf(root);
  const overlayEntries =
    deployment === null
      ? []
      : collectOverlayEntityIndexEntries(root, deployment, entityIndexOutputPathIn(root));
  if (deployment === null) {
    const notice = skippedOverlayEntitiesNotice(root, entityIndexOutputPathIn(root));
    if (notice !== null) omitted.push(notice);
  }
  if (scan.packages.length > 0 || overlayEntries.length > 0) {
    const entries = collectEntityIndexEntries(scan.packages, overlayEntries);
    artefacts.push({
      path: entityIndexOutputPathIn(root),
      content: emitEntityIndex(entries, INSTANCE_ENTITY_INDEX_HEADER),
      label: `the test entity index (${String(entries.length)} module(s))`,
    });
  }

  // --- the deployment's own (§2.2, feature 107) ---------------------------
  //
  // Not an `artefacts.push`, and the difference is the whole of the report
  // contract's §1: those three are `.gitignore`d facts about *this install* and
  // these are a committed fact about the client's own tree. Rendering them in
  // the same run is right — one walk of `node_modules` answers both — but
  // mixing them into one list would put a committed artefact under a header
  // telling its reader not to commit it.
  //
  // A deployment tree that is not there is an omission and not a refusal, in the
  // discipline the two members above already use: `endora new instance` writes
  // `apps/<deployment>/`, and a client who deleted it has said something.
  let divergence: readonly InstanceDivergence[] = [];
  try {
    divergence = await renderInstanceDivergence({
      root,
      packages: scan.packages,
      firstParty: firstPartyModulePairs(options),
    });
    if (divergence.length === 0) {
      omitted.push(
        `the divergence report — this instance has no \`apps/<deployment>/\` tree, so there is ` +
          `no deployment whose divergence from core could be derived. \`endora new instance\` ` +
          `writes one`,
      );
    }
  } catch (error: unknown) {
    if (!(error instanceof DivergenceHostError)) throw error;
    // Exit 2, never a silent skip: the report's own §5 is one refusal per input
    // whose absence would make a predicate vacuously clean, and every one of
    // this half's inputs is of that kind — an unread composition reports every
    // decoration as owned by nobody.
    throw new GenerateHostError(error.message);
  }

  // --- the overlay boundary (`specs/190-overlay-full-modules/` FR-071) --------
  //
  // Over the same overlay sources the divergence half reads, and over every
  // deployment on disk for the same reason: a client's tree holds them all, and an
  // edge into another deployment is one of the findings. Nothing is written for it;
  // its findings are printed and refuse the run after the artefacts are on disk.
  const overlaySources = overlayBoundaryInputUnder(root);
  const overlayBoundary = analyzeOverlayBoundary(overlaySources).findings;
  const overlayMerge = overlayMergeWarnings(overlaySources.sources);

  // No member and no deployment is a workspace this command has anything to do
  // with, and a run that wrote nothing and said it succeeded is the silent green
  // the whole estate refuses. It is a refusal the operator can act on — exit 1 —
  // because the remedy is theirs: scaffold a member, or stop running this.
  //
  // The divergence half counts toward "it rendered something": a headless
  // instance with a deployment tree is a tree this command still has an answer
  // for, and refusing it would be the command declining to describe the one
  // thing about that tree a client is asked to trust.
  //
  // **The entity index counts too, and that narrows this refusal rather than
  // weakening it** (T065). Its reason is *a run that wrote nothing and said it
  // succeeded*, so what it may fire on is an empty `artefacts` — and a host with
  // a module installed now has one entry there whatever its members are. The
  // state that remains is a workspace with no member, no deployment **and no
  // module**, which is a directory this command genuinely has nothing to say
  // about. The message names that third condition rather than continuing to
  // claim the first two are the whole of it.
  if (artefacts.length === 0 && divergence.length === 0) {
    throw new GenerateInputError(
      `${root} has no admin project, no documentation site, no \`apps/<deployment>/\` tree and ` +
        `no installed module package, so this command has nothing to render:\n` +
        `${omitted.map((reason) => `  - ${reason}`).join('\n')}\n` +
        `  - the test entity index — ${
          scan.packages.length === 0
            ? 'no `@endora-commerce/*` module package is installed, so the index would name none'
            : 'rendered'
        }`,
    );
  }

  if (options.dryRun !== true) {
    // Before the writes: where names differ only in case, an orphan and its successor
    // are one file, and removing it afterwards would take the new one away.
    for (const orphan of orphanRegistries) rmSync(orphan);
    for (const artefact of artefacts) {
      mkdirSync(dirname(artefact.path), { recursive: true });
      writeFileSync(artefact.path, artefact.content, 'utf8');
    }
    for (const report of divergence) {
      for (const rendering of report.renderings) {
        mkdirSync(dirname(rendering.outputPath), { recursive: true });
        writeFileSync(rendering.outputPath, rendering.content, 'utf8');
      }
    }
  }
  return {
    root,
    artefacts,
    modules: scan.packages.length,
    excluded: scan.skipped,
    omitted,
    collected,
    swept,
    divergence,
    overlayBoundary,
    overlayMerge,
    declared: release.declared,
    unlisted: release.unlisted,
    releaseIndexError: release.releaseIndexError,
    packageAdmit: packageAdmitFindings(scan, firstPartyModulePairs(options)),
    palette,
    orphanRegistries,
    adminForms,
    dryRun: options.dryRun === true,
  };
}

/**
 * This release's first-party module packages, as `<package name>\0<module id>`
 * (`specs/189-command-middleware/contracts/module-origin.md` §2): the package's
 * own name **and** its module id must be one entry of this CLI's release index,
 * the same pair the platform's generated first-party list holds. An index this
 * run cannot read makes no package first-party — the boot answers the same
 * question from the platform's own list, and a refusal here is never weaker
 * than that one.
 */
function firstPartyModulePairs(options: GenerateOptions): ReadonlySet<string> {
  let index: ReleaseIndex | null = null;
  try {
    const file = options.releaseIndexFile ?? ownReleaseIndexPath();
    index = parseReleaseIndex(readFileSync(file, 'utf8'), file);
  } catch {
    index = null;
  }
  return new Set((index?.packages ?? []).map((entry) => `${entry.name}\0${entry.moduleId ?? ''}`));
}

/**
 * The installed packages whose manifest declares `admit` command middleware
 * and that are not a first-party module package of this release
 * ({@link firstPartyModulePairs}).
 */
function packageAdmitFindings(
  scan: ReturnType<typeof scanInstalledModulePackages>,
  firstParty: ReadonlySet<string>,
): PackageAdmitFinding[] {
  const findings: PackageAdmitFinding[] = [];
  for (const pkg of scan.packages) {
    const target = pkg.exports.get('.');
    if (target === undefined) continue;
    const file = join(pkg.dir, target);
    if (!existsSync(file)) continue;
    const admits = commandMiddlewareDeclarationsIn(
      readFileSync(file, 'utf8'),
      file,
    ).declarations.filter((declaration) => declaration.phase === 'admit');
    if (admits.length === 0 || firstParty.has(`${pkg.name}\0${pkg.moduleId}`)) continue;
    findings.push({
      moduleId: pkg.moduleId,
      packageName: pkg.name,
      middleware: admits.map((declaration) => declaration.id),
    });
  }
  return findings.sort((a, b) => a.moduleId.localeCompare(b.moduleId));
}

function spawnStep(step: GenerateStep): Promise<number> {
  return new Promise((resolveCode) => {
    const child = spawn(step.bin, [...step.argv], { cwd: step.cwd, stdio: 'inherit' });
    child.on('error', () => resolveCode(127));
    child.on('close', (code) => resolveCode(code ?? 1));
  });
}

/** `a, b and c`. */
function listed(items: readonly string[]): string {
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

/** `invoices needs document_templates (dependencies)`. */
function needLine(moduleId: string, neededBy: readonly ReleaseModuleNeed[]): string {
  return listed(neededBy.map((need) => `${need.moduleId} needs ${moduleId} (${need.field})`));
}

/**
 * Declare and install the release modules the installed ones need, until none
 * is missing — see the file header and `./release-modules.ts`.
 *
 * Round by round, because a module this run adds may itself need another: each
 * round declares every package it can, runs one `pnpm install`, and reads
 * `node_modules` again. A round never declares a package an earlier round
 * installed — if the install did not put it there, a second install would not
 * either, and that is a refusal — so the loop ends within as many rounds as the
 * release has packages.
 */
async function declareReleaseModules(
  root: string,
  initial: ReturnType<typeof scanInstalledModulePackages>,
  options: GenerateOptions,
): Promise<{
  readonly scan: ReturnType<typeof scanInstalledModulePackages>;
  readonly declared: readonly DeclaredReleaseModule[];
  readonly unlisted: readonly UnlistedReleaseModule[];
  readonly releaseIndexError: string | null;
}> {
  let scan = initial;
  const declared: DeclaredReleaseModule[] = [];
  let unlisted: UnlistedReleaseModule[] = [];
  let index: ReleaseIndex | null = null;
  let releaseIndexError: string | null = null;
  const installed = new Set<string>();
  const manifestPath = join(root, 'package.json');

  for (let round = 0; ; round += 1) {
    let needs: ReadonlyMap<string, readonly ReleaseModuleNeed[]>;
    try {
      needs = await missingReleaseModules(root, scan.packages);
    } catch (error: unknown) {
      if (error instanceof InstanceHostError) throw new GenerateHostError(error.message);
      throw error;
    }
    unlisted = [];
    if (needs.size === 0) break;

    if (index === null && releaseIndexError === null) {
      const file = options.releaseIndexFile ?? ownReleaseIndexPath();
      try {
        index = parseReleaseIndex(readFileSync(file, 'utf8'), file);
      } catch (error: unknown) {
        releaseIndexError = `${file}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const byModule = new Map<string, ReleaseIndexEntry>();
    for (const entry of index?.packages ?? []) {
      if (entry.moduleId !== undefined) byModule.set(entry.moduleId, entry);
    }
    const planned: {
      entry: ReleaseIndexEntry;
      moduleId: string;
      neededBy: readonly ReleaseModuleNeed[];
    }[] = [];
    for (const [moduleId, neededBy] of needs) {
      const entry = byModule.get(moduleId);
      if (entry === undefined) unlisted.push({ moduleId, neededBy });
      else planned.push({ entry, moduleId, neededBy });
    }
    if (planned.length === 0) break;

    const again = planned.filter((plan) => installed.has(plan.entry.name));
    if (again.length > 0 || round > (index?.packages.length ?? 0)) {
      throw new GenerateHostError(
        `\`pnpm install\` ran and ${listed(again.map((plan) => plan.entry.name))} is still not ` +
          `in ${join(root, 'node_modules')}, so ${needLine(again[0]?.moduleId ?? '', again[0]?.neededBy ?? [])} ` +
          `is still unmet. ${manifestPath} declares it; check that the install can reach the ` +
          `registry publishing it, then run \`pnpm run setup\` again.`,
      );
    }

    // The range the platform is declared at, operator kept — the release moves
    // as one number. A platform not declared at a version (a `file:` tarball,
    // a tag) gives no range to copy, so the release's own version is written,
    // exact.
    let text: string;
    let manifest: {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
      optionalDependencies?: Record<string, unknown>;
    };
    try {
      text = readFileSync(manifestPath, 'utf8');
      manifest = JSON.parse(text) as typeof manifest;
    } catch (error: unknown) {
      throw new GenerateHostError(
        `${manifestPath} could not be read as JSON ` +
          `(${error instanceof Error ? error.message : String(error)}), so the module the ` +
          `installed ones need cannot be declared in it.`,
      );
    }
    const platformName = index?.packages.find((entry) => entry.name.endsWith('/platform'))?.name;
    const platformSpec =
      platformName === undefined ? undefined : manifest.dependencies?.[platformName];
    const platformVersion = typeof platformSpec === 'string' ? movableVersion(platformSpec) : null;
    const before = text;
    for (const plan of planned) {
      const name = plan.entry.name;
      const existing = [
        manifest.dependencies,
        manifest.devDependencies,
        manifest.optionalDependencies,
      ]
        .map((field) => field?.[name])
        .find((spec): spec is string => typeof spec === 'string');
      const spec =
        existing ??
        (platformVersion === null
          ? plan.entry.version
          : rewriteRange(platformSpec as string, platformVersion)!);
      if (existing === undefined) {
        try {
          text = insertDependency(text, name, spec);
        } catch (error: unknown) {
          throw new GenerateHostError(
            `${manifestPath} could not be edited to declare ${name} ` +
              `(${error instanceof Error ? error.message : String(error)}). Add ` +
              `\`"${name}": "${spec}"\` to its \`dependencies\` — ${needLine(plan.moduleId, plan.neededBy)} — ` +
              `and run \`pnpm run setup\` again.`,
          );
        }
      }
      declared.push({
        packageName: name,
        spec,
        moduleId: plan.moduleId,
        neededBy: plan.neededBy,
        written: existing === undefined,
      });
    }
    // A dry run stops at the first round: what the next would add depends on
    // what this one installs.
    if (options.dryRun === true) break;

    if (text !== before) writeFileSync(manifestPath, text, 'utf8');
    const step: GenerateStep = {
      command: INSTALL_AFTER_CHANGE_COMMAND,
      bin: 'pnpm',
      argv: INSTALL_AFTER_CHANGE,
      cwd: root,
    };
    options.echo?.(
      `${step.command} — ${listed(planned.map((plan) => plan.entry.name))}, which ` +
        `${listed(planned.map((plan) => needLine(plan.moduleId, plan.neededBy)))}`,
    );
    const code = await (options.run ?? spawnStep)(step);
    if (code !== 0) {
      throw new GenerateHostError(
        `\`${step.command}\` failed (exit ${String(code)}) in ${root}. ${manifestPath} already ` +
          `declares ${listed(planned.map((plan) => plan.entry.name))}, so once the install can ` +
          `run, \`pnpm run setup\` continues from it.`,
      );
    }
    for (const plan of planned) installed.add(plan.entry.name);
    scan = scanInstalledModulePackages(root);
    if (scan.root === null) {
      throw new GenerateHostError(
        `\`${step.command}\` exited 0 and left no ${join(root, 'node_modules')}, so which modules ` +
          `this instance installed cannot be read. Run \`pnpm install\` and \`pnpm run setup\` again.`,
      );
    }
  }
  return { scan, declared, unlisted, releaseIndexError };
}

/** The lines the command prints, in order. Exported so a proof reads them. */
export function generateReport(result: GenerateResult): readonly string[] {
  const lines: string[] = [];
  // First, because the artefacts below name what it installed.
  for (const entry of result.declared) {
    lines.push(
      `${result.dryRun ? 'would declare' : 'declared'} ${entry.packageName} ${entry.spec} in ` +
        `package.json — ${needLine(entry.moduleId, entry.neededBy)}` +
        (result.dryRun ? '; and run `pnpm install`' : '; installed it'),
    );
  }
  for (const entry of result.unlisted) {
    lines.push(
      `not declared: ${entry.moduleId} — ${needLine(entry.moduleId, entry.neededBy)}, and no ` +
        `package of this release carries it` +
        (result.releaseIndexError === null
          ? ''
          : ` that this run could read (the release index: ${result.releaseIndexError})`) +
        `. The platform refuses to start without it unless every deployment declares it in ` +
        `\`omittedModules\``,
    );
  }
  lines.push(
    ...result.artefacts.map(
      (artefact) =>
        `${result.dryRun ? 'would write' : 'wrote'} ${relative(result.root, artefact.path)} — ` +
        `${artefact.label}`,
    ),
  );
  for (const orphan of result.orphanRegistries) {
    lines.push(
      `${result.dryRun ? 'would remove' : 'removed'} ${relative(result.root, orphan)} — the admin ` +
        `registry of a deployment that is no longer under apps/`,
    );
  }
  if (result.swept.length > 0) {
    lines.push(
      `removed ${String(result.swept.length)} module reference page(s) no installed module ` +
        `renders any more`,
    );
  }
  for (const report of result.divergence) {
    for (const rendering of report.renderings) {
      lines.push(
        `${result.dryRun ? 'would write' : 'wrote'} ` +
          `${relative(result.root, rendering.outputPath)} — ${rendering.label} ` +
          `(${String(report.overlayModules.length)} overlay module(s), ` +
          `${String(report.entries)} divergence(s)). Commit it: it is a fact about your tree`,
      );
    }
    // The generator writes the artefact whatever it found, exactly as this
    // repository's does; a finding is something the client can act on and the
    // person running this is the person who can.
    for (const finding of report.findings.filter(isDivergenceError)) {
      lines.push(`  [${finding.kind}] ${finding.where}: ${finding.detail}`);
    }
    // 189 FR-051 — a warning is printed under its own heading and refuses
    // nothing. `deprecated-decoration` was the one, in 0.113.0; it is an error since 0.114.0.
    const warnings = report.findings.filter((finding) => !isDivergenceError(finding));
    if (warnings.length > 0) {
      lines.push('warnings:');
      for (const finding of warnings) {
        lines.push(`  [${finding.kind}] ${finding.where}: ${finding.detail}`);
      }
    }
    // Never folded into "declares nothing": an absent declaration and one this
    // run could not read are the same answer only if you let them be.
    for (const field of report.unresolvedDeclaration) {
      lines.push(
        `  [unreadable-declaration] ${report.deployment}: ${field} is not written as a literal, ` +
          `so this report was derived as though it were absent`,
      );
    }
  }
  // After the divergence lines and before the summary of copies, so a finding sits
  // beside the other findings this run printed.
  for (const finding of result.overlayBoundary) {
    lines.push(
      `[overlay-boundary] ${finding.file}:${String(finding.line)}: overlay module ` +
        `${finding.importer} imports '${finding.specifier}' from overlay module ` +
        `${finding.target}${
          finding.targetDeployment === finding.importerDeployment
            ? ''
            : ` of deployment ${finding.targetDeployment}`
        } — fails ${finding.failed.map((clause) => `[${clause}]`).join(' ')}`,
    );
  }
  lines.push(...overlayMergeLines(result.overlayMerge));
  lines.push(...paletteReport(result.palette));
  lines.push(...adminFormsLines(result.adminForms));
  if (result.collected !== null) {
    lines.push(
      `copied ${String(result.collected.copied.length)} module-owned page(s) into ` +
        `${result.collected.modulesRoot}` +
        (result.collected.removed.length === 0
          ? ''
          : `, removing ${String(result.collected.removed.length)} the previous run wrote`),
    );
  }
  // A member this instance does not have is named, never silently skipped:
  // a client who does not know a surface is missing goes looking for it.
  for (const reason of result.omitted) lines.push(`omitted ${reason}`);
  // R8.2 — the exclusion is said out loud. A module that is simply not there is
  // indistinguishable from a module nobody installed.
  for (const skipped of result.excluded) {
    lines.push(
      skipped.kind === 'links-out-of-node-modules'
        ? `excluded ${skipped.name} — links-out-of-node-modules, real path ${skipped.realPath}. ` +
            `A linked package is invisible to this instance's runtime discovery too, so an ` +
            `artefact naming it would register a screen the backend never composes. Develop it ` +
            `as an overlay module under \`apps/<deployment>/modules/\`, or \`pnpm pack\` it and ` +
            `install the tarball.`
        : `excluded ${skipped.at} — unreadable: ${skipped.reason}`,
    );
  }
  return lines;
}

/**
 * Why this run is not a success, or `null` when it is one.
 *
 * **The report is written either way** — *"the generator writes the artefact
 * whatever it found"* is the report contract's, and a client needs the artefact
 * to see what the finding is about. What an instance lacks is the other half:
 * in this repository a finding is `check:divergence`'s, which exits 1, and an
 * instance has no check estate (`instance-tree.md` §2.5). So this command is
 * the only instrument a client runs, and one that printed a finding and exited
 * 0 made `pnpm run setup` a green run over a deployment nobody had explained.
 *
 * No ledger and no flag to waive it, for the reason the check has none: every
 * finding is a file the deployment owns and one edit from compliance. The overlay
 * boundary's findings (FR-071) refuse the run on the same terms — `check:module-boundary`
 * is their instrument here and has no other in an instance.
 */
export function generateFindingsRefusal(result: GenerateResult): string | null {
  const sections = [
    divergenceFindingsSection(result),
    overlayBoundarySection(result),
    packageAdmitSection(result),
    adminFormsSection(result.adminForms),
  ].filter((section): section is string[] => section !== null);
  if (sections.length === 0) return null;
  return [...sections.flat(), 'Fix them and run `pnpm run generate` again.'].join('\n');
}

function divergenceFindingsSection(result: GenerateResult): string[] | null {
  // Errors only: a warning was printed by `generateReport` and refuses nothing (189 FR-051).
  const findings = result.divergence.flatMap((report) => report.findings.filter(isDivergenceError));
  const unreadable = result.divergence.flatMap((report) =>
    report.unresolvedDeclaration.map((field) => `${report.deployment}: ${field}`),
  );
  if (findings.length === 0 && unreadable.length === 0) return null;
  const lines: string[] = [
    `the divergence report ${result.dryRun ? 'would be' : 'was'} written, and it is not clean: ` +
      `${String(findings.length)} finding(s)` +
      (unreadable.length === 0
        ? ''
        : ` and ${String(unreadable.length)} declaration field(s) not written as a literal`) +
      `. Each is listed above with the file it is about; what each kind asks for:`,
  ];
  const kinds = [...new Set(findings.map((finding) => finding.kind))].sort();
  for (const kind of kinds) {
    const remedy = (DIVERGENCE_REMEDIES[kind as DivergenceFindingKind] ?? '')
      // The remedies are written for this repository's layout; an instance's
      // deployment tree is one level up, beside the backend member.
      .split('backend/src/apps/')
      .join('apps/');
    lines.push(`  [${kind}]`, ...remedy.split('\n').map((line) => `    ${line}`));
  }
  if (unreadable.length > 0) {
    lines.push(
      `  [unreadable-declaration]`,
      `    A field of \`apps/<deployment>/divergence.ts\` is not written as a literal, so the`,
      `    report was derived as though it were absent. Write \`omittedModules\`,`,
      `    \`decorationOrder\` and \`reasons\` as literals in that file.`,
    );
  }
  return lines;
}

/**
 * The overlay boundary's half (FR-071). No waiver, for the reason the divergence half
 * has none: each finding is one import in the client's own tree, one edit from the
 * sanctioned shape.
 */
function overlayBoundarySection(result: GenerateResult): string[] | null {
  if (result.overlayBoundary.length === 0) return null;
  const clauses = [
    ...new Set(result.overlayBoundary.flatMap((finding) => finding.failed)),
  ] as OverlayBoundaryClause[];
  const order = Object.keys(OVERLAY_BOUNDARY_CLAUSES) as OverlayBoundaryClause[];
  return [
    `the artefacts ${result.dryRun ? 'would be' : 'were'} written, and the overlay boundary is ` +
      `not clean: ${String(result.overlayBoundary.length)} import(s) ` +
      `between overlay modules, each listed above. The one import an overlay module may make ` +
      `of another is \`import type\` of the sibling's \`ports.ts\`, in the same deployment, ` +
      `by a module that declares the sibling in its manifest \`dependencies\`. What each ` +
      `failed clause asks for:`,
    ...order
      .filter((clause) => clauses.includes(clause))
      .flatMap((clause) => [`  [${clause}]`, `    ${OVERLAY_BOUNDARY_CLAUSES[clause]}`]),
  ];
}

/**
 * The command-middleware half (189, D-296.3): an installed package may
 * contribute `observe` middleware only, and no grant changes that.
 */
function packageAdmitSection(result: GenerateResult): string[] | null {
  if (result.packageAdmit.length === 0) return null;
  return [
    `${String(result.packageAdmit.length)} installed package(s) declare admit command middleware, which ` +
      `an installed package may not contribute (ruling D-296.3) — the platform refuses to boot with ` +
      `CommandMiddlewareOriginError:`,
    ...result.packageAdmit.map(
      (finding) =>
        `  ${finding.packageName} (${finding.moduleId}): ${finding.middleware.map((id) => `'${id}'`).join(', ')}`,
    ),
    `  [package-admit-middleware]`,
    `    Ask the package's author for a release that declares it as observe, or move the admission`,
    `    rule into one of this deployment's own overlay modules under apps/<deployment>/modules/.`,
  ];
}

/**
 * Why the palette half of this run is not a success, or `null` — exit 1 after
 * writing, as {@link generateFindingsRefusal} (FR-085).
 */
export function generatePaletteRefusal(result: GenerateResult): string | null {
  return paletteRefusal(result.palette);
}

/** Is this instance's admin registry the same as the one on disk? */
export function artefactIsCurrent(artefact: GeneratedArtefact): boolean {
  if (!existsSync(artefact.path)) return false;
  return readFileSync(artefact.path, 'utf8') === artefact.content;
}

/**
 * The "do not edit" header the documentation artefacts carry in an instance.
 *
 * A separate value from the registry's because the comment syntax differs — a
 * `.js` sidebar fragment and a markdown page — and separate from
 * `composer:generate`'s because the two hosts tell a reader different things to
 * run. An artefact naming `composer:generate` would send a client to a script
 * their tree does not have.
 */
const INSTANCE_DOCS_HEADER =
  `// AUTO-GENERATED by \`endora generate\` — DO NOT EDIT, and do not commit.\n` +
  `// It names the module packages THIS instance installed, so it is a fact about\n` +
  `// the install and not about the tree. \`.gitignore\` covers it;\n` +
  `// \`pnpm run generate\` rewrites it.\n`;

/** The same, for a markdown page, whose comment syntax is HTML's. */
const INSTANCE_DOCS_PAGE_HEADER =
  `<!-- AUTO-GENERATED by \`endora generate\` — DO NOT EDIT, and do not commit.\n` +
  `     It names the module packages THIS instance installed, so it is a fact\n` +
  `     about the install and not about the tree. \`.gitignore\` covers it;\n` +
  `     \`pnpm run generate\` rewrites it. -->`;

/** The "do not edit" header an instance's artefacts carry. */
const GENERATED_REGISTRY_HEADER =
  `// AUTO-GENERATED by \`endora generate\` — DO NOT EDIT, and do not commit.\n` +
  `// It names the module packages THIS instance installed, so it is a fact about\n` +
  `// the install and not about the tree: a different module set is a different\n` +
  `// bundle. \`.gitignore\` covers it; \`pnpm run generate\` rewrites it.\n`;

/** The same, for the entity index, whose staleness is a test asking about no table. */
const INSTANCE_ENTITY_INDEX_HEADER =
  `// AUTO-GENERATED by \`endora generate\` — DO NOT EDIT, and do not commit.\n` +
  `// It names the module packages THIS instance installed, so it is a fact about\n` +
  `// the install and not about the tree. \`.gitignore\` covers it;\n` +
  `// \`pnpm run generate\` rewrites it, and a stale index is a test asking the ORM\n` +
  `// about a table nothing mapped.\n`;

/** The same, for the stylesheet, whose comment syntax is CSS's. */
const GENERATED_STYLESHEET_HEADER =
  `/* AUTO-GENERATED by \`endora generate\` — DO NOT EDIT, and do not commit.\n` +
  ` * It names the packages THIS instance installed, so it is a fact about the\n` +
  ` * install and not about the tree. \`.gitignore\` covers it; \`pnpm run generate\`\n` +
  ` * rewrites it.\n`;
