/**
 * The package-scope hosts — one per rule whose `EstateEntry.host` is `'built'`
 * (`specs/101-endora-check/contracts/package-scope-layout.md` §6).
 *
 * A host does three things and no more: it derives the rule's population from
 * the {@link PackageLayout}, it calls the **relocated analysis** — the same
 * function `backend/scripts/check-<name>.ts` calls — and it turns the result
 * into a {@link RuleResult}. It re-implements no predicate. A second
 * implementation of an analysis is the defect this repository is built against,
 * in its purest form.
 *
 * The order the verdicts are decided in is `exit-reduction.md` §2's, and it is
 * the same three lines in every host:
 *
 *   1. no declaration for the subject → `not-applicable`, naming the absent
 *      declaration;
 *   2. a declaration and a walk that came back short → `unreadable`, exit 2;
 *   3. otherwise `ran`, with the estate's own `read:` line.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import ts from 'typescript';

import { SUPPORTED_LANGUAGES } from '@endora-commerce/contracts';

import {
  barrelKeyOf,
  publishedSurface,
  PUBLISHED_SUBPATHS,
  type HostPackage,
  type PlatformSurface,
} from '../lib/platform-surface.js';
import { declaresRegisterModule } from '../lib/module-roots.js';
import { providedPortNames } from '../lib/port-registrations.js';
import { readSizeRefusal, type ReadCoverage, type ReadSizeInput } from '../lib/read-size.js';
import {
  checkBlockRenderers,
  declaredLayerCount,
  describeBlockRendererPackage,
  PREFIX as BLOCK_RENDERERS_PREFIX,
} from '../rules/block-renderers.js';
import { checkBundlePairing, type ModuleUnderCheck } from '../rules/bundle-pairing.js';
import {
  checkModuleLayers,
  describeModuleLayersPackage,
  judgedLayersDeclared,
  PREFIX as MODULE_LAYERS_PREFIX,
} from '../rules/module-layers.js';
import { checkExtensibleTables, publishedBindings } from '../rules/extensible-tables.js';
import {
  ENTITY_HINT,
  checkMergeParticipation,
  mergeDeclarationsFromManifest,
  persistedEntitiesFromSource,
  polymorphicCandidatesFromSource,
  polymorphicReferenceAdvisories,
  type ManifestMergeDeclarations,
  type PolymorphicCandidate,
} from '../rules/merge-participation.js';
import {
  analyzeSource as commandCoverageAnalyse,
  collectScannedFiles,
  isScannedPath as commandCoverageOpens,
} from '../rules/command-coverage.js';
import {
  analyzeSource as containerAnalyse,
  collectModuleFiles,
} from '../rules/container-imports.js';
import {
  analyzeSource as entityDecoratorsAnalyse,
  collectSourceFiles as collectEntityDecoratorFiles,
  findingMessage as entityDecoratorsMessage,
} from '../rules/entity-decorators.js';
import {
  PREFIX as ENTITY_NULL_PREFIX,
  checkEntityNullComparisons,
  collectEntityNullSources,
  describeEntityNullComparison,
  keyOf as entityNullKeyOf,
  readCompilerOptions,
} from '../rules/entity-null-comparisons.js';
import {
  checkNulBytes,
  isScannablePath,
  SKIPPED_DIRECTORIES,
  type ScannedFile,
} from '../rules/nul-bytes.js';
import {
  analyzeSource as channelAnalyse,
  collectChannelSources,
} from '../rules/channel-resolution.js';
import {
  checkDefaultLanguageProse,
  collectProseSources,
  DETECTED_LANGUAGES,
  isScannedPath as defaultLanguageProseOpens,
  ledgerKey as proseLedgerKey,
} from '../rules/default-language-prose.js';
import {
  checkDiacriticFolds,
  collectFoldSources,
  isScannablePath as foldsScannablePath,
} from '../rules/diacritic-folds.js';
import {
  collectEntryScopeSources,
  declaredProgramEntryPoints,
  findEntrySites,
  keyOf as entryScopeKeyOf,
  violationsOf as entryScopeViolations,
} from '../rules/entry-scope.js';
import {
  analyzeSource as relationAnalyse,
  collectSources as collectRelationSources,
  findingKey as relationKey,
  isViolation as isRelationViolation,
  RELATION_DECORATOR_HINT,
} from '../rules/kernel-boundary.js';
import {
  checkPlatformSurface,
  collectPlatformSurfaceSources,
  collectPlatformSurfaceTestSources,
  keyOf as platformSurfaceKeyOf,
  remedyOf as platformSurfaceRemedy,
} from '../rules/platform-surface.js';
import {
  checkPortShape,
  collectPortShapeSources,
} from '../rules/port-shape.js';
import {
  checkTransactionContext,
  collectTransactionSources,
  keyOf as transactionKeyOf,
} from '../rules/transaction-context.js';
import {
  checkSubscribeSeam,
  checkWorkerSeam,
  collectSeamFiles,
  keyOf as subscriptionKeyOf,
  workerKeyOf,
} from '../rules/subscribe-seam.js';
import {
  checkQueueNames,
  collectQueueNameFiles,
  keyOf as queueNameKeyOf,
  remedyFor as queueNameRemedy,
} from '../rules/queue-names.js';
import {
  checkEntryPresence,
  collectPresenceFiles,
  keyOf as presenceKeyOf,
  remedyFor as presenceRemedy,
} from '../rules/entry-presence.js';
import {
  checkPortCatches,
  collectPortCatchFiles,
  keyOf as portCatchKeyOf,
  resolvedPortNames,
} from '../rules/port-catches.js';
import { readPeerOwners } from './peer-owners.js';
import {
  PREFIX as QUERY_BUILDER_PREFIX,
  checkQueryBuilderScope,
  classificationsOf,
  describeQueryBuilderFinding,
  keyOf as queryBuilderKeyOf,
} from '../rules/query-builder-scope.js';
import {
  ENTITY_DECORATOR_HINT,
  analyzeEmittedFiles,
  analyzeSource as analyzeEntitySource,
  classifyFindings,
  declaredEntityClasses,
  PREFIX as TENANT_PREFIX,
  remedyFor as tenantRemedy,
  walk as walkEntitySources,
  walkEmitted,
} from '../rules/entity-tenant-classification.js';

import { estateEntry, type EstateEntry } from './estate.js';
import {
  isFile,
  layerExpectation,
  type DeclaredLayer,
  type PackageLayout,
} from './layout.js';
import type { Finding, RuleResult } from './run.js';

/** A rule's package-scope host. Pure but for reading the package off disk. */
export type PackageRuleHost = (layout: PackageLayout) => RuleResult;

/** The estate's `sources=` token for a package: its own `exports` map. */
const PACKAGE_EXPORTS = 'package-exports';

function entryOf(id: string): EstateEntry {
  const entry = estateEntry(id);
  if (entry === undefined) {
    // Unreachable through `runCheck`, which iterates the estate; a host called
    // directly with an unknown id must not answer with a default.
    throw new Error(`[endora check] no estate entry for \`${id}\``);
  }
  return entry;
}

function notApplicable(id: string, explanation: string): RuleResult {
  return {
    id,
    verdict: 'not-applicable',
    findings: [],
    acknowledged: [],
    readSize: null,
    explanation,
    unevaluatedSignals: entryOf(id).partial ?? [],
  };
}

function unreadable(id: string, explanation: string, readSize: ReadSizeInput | null): RuleResult {
  return {
    id,
    verdict: 'unreadable',
    findings: [],
    acknowledged: [],
    readSize,
    explanation,
    unevaluatedSignals: entryOf(id).partial ?? [],
  };
}

function ran(id: string, readSize: ReadSizeInput, findings: readonly Finding[]): RuleResult {
  return {
    id,
    verdict: 'ran',
    findings,
    acknowledged: [],
    readSize,
    explanation: '',
    unevaluatedSignals: entryOf(id).partial ?? [],
  };
}

/**
 * The one sentence a `not-applicable`-from-a-declaration verdict prints.
 *
 * It names the declaration the rule looked for and did not find. That sentence
 * is what makes the verdict auditable by its reader, and it is the whole
 * difference between this verdict and a skip.
 */
function absentDeclaration(entry: EstateEntry): string {
  const declaration = entry.subjectDeclaration?.declaration ?? 'subject';
  return `no ${declaration}: this rule has no subject in this package`;
}

/**
 * Turn a walk plus its declared expectation into either `ran`'s read line or the
 * short-walk refusal, in one place.
 *
 * `read-size.ts`'s three refusal kinds are already the estate's, and a
 * `no-expectation` verdict is caught by the caller before it gets here — it is
 * `not-applicable`, not a refusal (§3).
 */
function readSizeOrShortWalk(
  id: string,
  input: ReadSizeInput,
): { readonly ok: true } | { readonly ok: false; readonly result: RuleResult } {
  const refusal = readSizeRefusal(input);
  if (refusal === null) return { ok: true };
  return {
    ok: false,
    result: unreadable(
      id,
      `${refusal.message}. Supply the sources the package's \`exports\` map declares, or ` +
        `withdraw the declaration.`,
      input,
    ),
  };
}

/**
 * The coverage token for a rule's walk.
 *
 * Three answers, and they are `exit-reduction.md` §2's three states: a
 * refusal the layout could not derive at all, `null` for *no expectation* —
 * which is `not-applicable`, never `0/0` — and the token.
 */
function coverageOf(
  layout: PackageLayout,
  walked: readonly string[],
  opens: (path: string) => boolean,
): ReadCoverage | null | { readonly refusal: string } {
  if (layout.layerRefusal !== null) return { refusal: layout.layerRefusal };
  const expectation = layerExpectation(layout, walked, opens);
  if (expectation.expected.length === 0) return null;
  return {
    source: PACKAGE_EXPORTS,
    expected: expectation.expected.length,
    covered: expectation.covered.length,
  };
}

/** `true` when {@link coverageOf} answered with a refusal rather than a token. */
function isRefusal(
  value: ReadCoverage | null | { readonly refusal: string },
): value is { readonly refusal: string } {
  return value !== null && 'refusal' in value;
}

const opensTypeScript = (path: string): boolean =>
  path.endsWith('.ts') && !path.endsWith('.d.ts') && !path.endsWith('.test.ts');

/* ---------------------------------------------------------------- nul-bytes */

/**
 * The one rule with no repository input at all: its population is every file the
 * package holds, minus the same declared exclusions the repository host uses.
 *
 * `self-reported`, exactly as in this repository — nothing else derives "every
 * file that is not binary", and inventing a `package-exports` expectation for it
 * would be a second author that agrees with the walk by construction.
 */
const nulBytes: PackageRuleHost = (layout) => {
  const id = 'check:nul-bytes';
  const files: ScannedFile[] = [];
  for (const absolute of walkEverything(layout.packageRoot)) {
    const path = relative(layout.packageRoot, absolute).split(sep).join('/');
    if (!isScannablePath(path)) continue;
    files.push({ path, bytes: readFileSync(absolute) });
  }
  const result = checkNulBytes(files);
  const readSize: ReadSizeInput = { prefix: '[nul-bytes]', files: result.scanned };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.violations.map((finding) => ({
      rule: id,
      key: finding.path,
      location: `${finding.path}:${finding.line}:${finding.column}`,
      message:
        `${finding.count} raw NUL byte(s). Git classifies the file as binary, so every diff ` +
        `of it reads "Binary files differ" and the file stops being reviewable. Spell the ` +
        `byte as \`\\0\` — the same byte at runtime, and the diff comes back.`,
    })),
  );
};

/* ---------------------------------------------------------- block-renderers */

/**
 * A package's Page Builder renderers stay in their lane
 * (`specs/141-module-block-renderers/`, plan D11).
 *
 * The subject is the package's own declaration: an `exports` subpath publishing
 * a storefront layer, an e-mail layer or a block stylesheet, or a `blocks`
 * contribution in its admin layer. A package with none of them draws no block
 * and is `not-applicable`. A package that claims a renderer and whose manifest
 * this run cannot read is `unreadable` rather than clean: the manifest's
 * `blocks` is what a claim is judged against.
 */
const blockRenderers: PackageRuleHost = (layout) => {
  const id = 'check:block-renderers';
  const pkg = describeBlockRendererPackage(layout.packageRoot);
  if (pkg === null) {
    return unreadable(
      id,
      `${layout.packageRoot} could not be read as a module package: its \`package.json\` ` +
        `declares no \`endora: { "type": "module", "id": … }\`.`,
      null,
    );
  }

  const result = checkBlockRenderers([pkg]);
  const declared = declaredLayerCount(pkg);
  if (declared === 0 && result.claims === 0 && result.findings.length === 0) {
    return notApplicable(id, absentDeclaration(entryOf(id)));
  }

  const readSize: ReadSizeInput = {
    prefix: BLOCK_RENDERERS_PREFIX,
    files: pkg.filesRead.length,
    sites: result.claims,
    // Omitted, never `0/0`, for a package whose only claim is an admin
    // contribution: it declares no layer for a walk to be held to.
    ...(declared === 0
      ? {}
      : { coverage: [{ source: PACKAGE_EXPORTS, expected: declared, covered: result.layersRead }] }),
  };

  if (result.missingStylesheets.length > 0) {
    return unreadable(
      id,
      `the package's \`exports\` map declares \`./blocks.css\` and the file is not there ` +
        `(${result.missingStylesheets.map((path) => layout.keyOf(path)).join(', ')}). Build the ` +
        `stylesheet, or withdraw the declaration.`,
      readSize,
    );
  }
  if (result.unreadableManifests.length > 0) {
    return unreadable(
      id,
      `the package contributes a block renderer and the \`blocks\` its module manifest declares ` +
        `could not be read — as a literal array in the manifest at the package's root ` +
        `\`exports\` target or its source. A renderer is judged against that declaration, so ` +
        `this run cannot answer without it.`,
      readSize,
    );
  }
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.findings.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${layout.keyOf(finding.path)}|${String(finding.line)}`,
      location: `${layout.keyOf(finding.path)}:${String(finding.line)}`,
      message: `${finding.kind}: ${finding.detail}`,
    })),
  );
};

/* ------------------------------------------------------------ module-layers */

/**
 * A package's admin layer and its backend layer do not import each other, and
 * its neutral layers stay neutral (issue #2745).
 *
 * The subject is the package's own declaration: an `exports` subpath publishing
 * an admin, a backend or a neutral layer. A package with none of them has no
 * layer to cross and is `not-applicable`. The walk is every source file under
 * the package's source root, tests included, and the coverage token holds the
 * judged layers the map publishes against those the walk read a file of.
 */
const moduleLayers: PackageRuleHost = (layout) => {
  const id = 'check:module-layers';
  const pkg = describeModuleLayersPackage(layout.packageRoot);
  if (pkg === null) {
    return unreadable(
      id,
      `${layout.packageRoot} could not be read as a module package: its \`package.json\` ` +
        `declares no \`endora: { "type": "module", "id": … }\`.`,
      null,
    );
  }
  const declared = judgedLayersDeclared(pkg);
  if (declared.length === 0) return notApplicable(id, absentDeclaration(entryOf(id)));

  const result = checkModuleLayers([pkg]);
  const readSize: ReadSizeInput = {
    prefix: MODULE_LAYERS_PREFIX,
    files: result.filesRead,
    sites: result.sitesJudged,
    coverage: [{ source: PACKAGE_EXPORTS, expected: declared.length, covered: result.layersRead.size }],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.findings.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${layout.keyOf(finding.path)}|${String(finding.specifier)}`,
      location: `${layout.keyOf(finding.path)}:${String(finding.line)}`,
      message: `${finding.kind}: ${finding.detail}`,
    })),
  );
};

/* ----------------------------------------------------------- bundle-pairing */

/**
 * The two-language floor, and the single most likely thing a stranger gets
 * wrong.
 *
 * The subject is the manifest's `i18n.bundlesDir`, read from the **emitted**
 * manifest where the package emits — the platform composes a package through its
 * published artefact, so that is the value the platform will read. A package
 * declaring no bundles directory owes no translation and is `not-applicable`.
 *
 * `undeclared-bundle-dir` is declared unevaluated on the rule's line: the
 * directory names that signal probes come from *other* modules' manifests
 * (`declaredBundleDirectories`), and a lone package supplies none.
 */
const bundlePairing: PackageRuleHost = (layout) => {
  const id = 'check:bundle-pairing';
  const entry = entryOf(id);

  const manifest = readEmittedManifest(layout);
  if (manifest === null) {
    return unreadable(
      id,
      `the package's manifest could not be read at its \`exports\` root target. Build the ` +
        `package (\`pnpm run build\` in its directory) — the platform composes a module ` +
        `through its published artefact, so answering from source would make this verdict ` +
        `differ from the platform's.`,
      null,
    );
  }

  const bundlesDir = manifest.bundlesDir;
  if (bundlesDir === null || bundlesDir.length === 0) {
    return notApplicable(id, absentDeclaration(entry));
  }

  const languages = [...SUPPORTED_LANGUAGES];
  if (languages.length === 0) {
    return unreadable(
      id,
      `the platform's shipped-language set is empty, so every module is vacuously paired ` +
        `and the predicate has nothing to compare. Install \`@endora-commerce/contracts\`.`,
      null,
    );
  }

  const module: ModuleUnderCheck = {
    moduleId: layout.moduleId,
    directory: layout.packageRoot,
    bundlesDir,
  };
  const result = checkBundlePairing({ modules: [module], languages });
  const readSize: ReadSizeInput = {
    prefix: '[bundle-pairing]',
    files: result.filesRead.length,
    sites: result.classified.length,
    coverage: [
      { source: 'shipped-languages', expected: languages.length, covered: result.languagesProbed },
    ],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.findings.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${finding.language ?? '-'}|${layout.keyOf(finding.path)}`,
      location: layout.keyOf(finding.path),
      message: `${finding.kind}: ${finding.detail}`,
    })),
  );
};

/* -------------------------------------------------------- entity-decorators */

const entityDecorators: PackageRuleHost = (layout) => {
  const id = 'check:entity-decorators';
  const entry = entryOf(id);
  const files = collectEntityDecoratorFiles([layout.sourceRoot]);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[entity-decorators]',
    files: files.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const findings = files.flatMap((file) =>
    entityDecoratorsAnalyse(readFileSync(file, 'utf8'), layout.keyOf(file)),
  );
  return ran(
    id,
    readSize,
    findings.map((finding) => ({
      rule: id,
      key: `${finding.file}|${finding.name}|${finding.specifier}`,
      location: `${finding.file}:${finding.line}`,
      message: entityDecoratorsMessage(finding),
    })),
  );
};

/* -------------------------------------------------------- container-imports */

const containerImports: PackageRuleHost = (layout) => {
  const id = 'check:container-imports';
  const entry = entryOf(id);
  const files = collectModuleFiles([layout.sourceRoot]);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[container-imports]',
    files: files.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  // Attribution keys on the declared `endora.id`, never on a `modules/<id>/`
  // path segment: D-141 is this repository's convention and a stranger's
  // checkout has no reason to hold it.
  const hostResident = new Map([[layout.keyOf(layout.sourceRoot), layout.moduleId]]);
  const findings = files.flatMap((file) =>
    containerAnalyse(readFileSync(file, 'utf8'), layout.keyOf(file), hostResident),
  );

  return ran(
    id,
    readSize,
    findings.map((finding) => ({
      rule: id,
      key: `${finding.file}|${finding.specifier}`,
      location: `${finding.file}:${finding.line}`,
      message:
        `imports '${finding.specifier}'. A module sees exactly one kernel surface — ` +
        `\`ModuleContext\` — and spells the container's vocabulary through \`ctx.asClass\` / ` +
        `\`ctx.asFunction\` / \`ctx.asValue\`. A module that reaches the container directly ` +
        `can register a route, a worker or a subscriber that never passes through its ` +
        `gating seam, and nothing would notice.`,
    })),
  );
};

/* ----------------------------------------------------------- subscribe-seam */

const subscribeSeam: PackageRuleHost = (layout) => {
  const id = 'check:subscribe-seam';
  const entry = entryOf(id);
  const files = collectSeamFiles([layout.sourceRoot]);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const readSize: ReadSizeInput = {
    prefix: '[subscribe-seam]',
    files: sources.size,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const hostResidentModules = new Map([[layout.keyOf(layout.sourceRoot), layout.moduleId]]);
  const input = { sources, hostResidentModules };
  const subscriptions = checkSubscribeSeam(input, {});
  const workers = checkWorkerSeam(input, {});

  const findings: Finding[] = [
    ...subscriptions.violations.map((site) => ({
      rule: id,
      key: subscriptionKeyOf(site),
      location: `${site.file}:${site.line}`,
      message:
        `${site.receiver}.on('${site.event}') is an EventBus subscription outside the ` +
        `module's gating seam, so the handler keeps running with the module switched off ` +
        `(Constitution XVII). Register it from \`backend.ts\` with ` +
        `\`ctx.subscribe(event, handler)\`.`,
    })),
    ...workers.violations.map((site) => ({
      rule: id,
      key: workerKeyOf(site),
      location: `${site.file}:${site.line}`,
      message:
        `${site.spelling} is a BullMQ queue consumer outside the module's gating seam, so ` +
        `the platform cannot stop it: it is in no per-module registry and the presence ` +
        `reconcile has nothing to reconcile. Hand it to \`ctx.worker(worker)\`.`,
    })),
  ];

  const result = ran(id, readSize, findings);
  // The repository-scope host refuses a run that read no worker site at all,
  // because *that* tree is known to hold queue consumers. One package holding
  // none is the ordinary case, so the floor is stated rather than enforced.
  if (workers.sites.length > 0) {
    return { ...result, unevaluatedSignals: [] };
  }
  return result;
};

/* -------------------------------------------------------------- queue-names */

const queueNames: PackageRuleHost = (layout) => {
  const id = 'check:queue-names';
  const entry = entryOf(id);
  const files = collectQueueNameFiles([layout.sourceRoot]);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const readSize: ReadSizeInput = {
    prefix: '[queue-names]',
    files: sources.size,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const result = checkQueueNames({
    sources,
    hostResidentModules: new Map([[layout.keyOf(layout.sourceRoot), layout.moduleId]]),
  });

  const findings: Finding[] = result.findings.map((finding) => ({
    rule: id,
    key: queueNameKeyOf(finding.site),
    location: `${finding.site.file}:${finding.site.line}`,
    message: queueNameRemedy(finding),
  }));

  const outcome = ran(id, { ...readSize, sites: result.sites.length }, findings);
  // The repository-scope host refuses a run that resolved no queue name at all,
  // because *that* tree is known to hold queues. One package holding none is
  // the ordinary case — most modules ship no worker — so the floor is stated
  // rather than enforced.
  if (result.resolved.length > 0) {
    return { ...outcome, unevaluatedSignals: [] };
  }
  return outcome;
};

/* --------------------------------------------------------- command-coverage */

/**
 * Principle XIII, and the one rule here whose repository host stages its
 * findings.
 *
 * That staging is `MIGRATED_MODULES`, a rollout ledger of *these* modules, and a
 * third-party package is in no rollout. So every finding is blocking, which is
 * what `--strict` already means in this repository and what CI already runs.
 */
const commandCoverage: PackageRuleHost = (layout) => {
  const id = 'check:command-coverage';
  const entry = entryOf(id);
  const files = collectScannedFiles(layout.sourceRoot);
  // The rule's own membership predicate, not a `.ts` test: this walk prunes
  // `migrations` by design, so a package that publishes a `./migrations` layer
  // must not be reported short for a layer the rule excludes.
  const coverage = coverageOf(layout, files, (path) =>
    commandCoverageOpens(path, layout.sourceRoot),
  );
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[command-coverage]',
    files: files.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const findings = files.flatMap((file) => {
    const key = layout.keyOf(file);
    return commandCoverageAnalyse(key, readFileSync(file, 'utf8'));
  });

  return ran(
    id,
    readSize,
    findings.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${finding.filePath}|${finding.method}`,
      location: `${finding.filePath}:${finding.line ?? '?'}`,
      message: `${finding.kind}: ${finding.message}`,
    })),
  );
};

/* ------------------------------------------------------- channel:resolution */

/**
 * Constitution XII — the request's sales channel is resolved once, by the
 * canonical resolver, and no module re-derives it.
 *
 * Unconditional: every module's backend sources are the subject, and there is
 * no declaration a package can decline to make. This repository's rollout
 * allow-list does not travel — a stranger's package is in no rollout of ours —
 * so every violation is blocking.
 */
const channelResolution: PackageRuleHost = (layout) => {
  const id = 'channel:resolution';
  const entry = entryOf(id);
  const files = collectChannelSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[channel-resolution]',
    files: files.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const findings = files.flatMap((file) =>
    channelAnalyse(readFileSync(file, 'utf8'), layout.keyOf(file)),
  );

  return ran(
    id,
    readSize,
    findings.map((violation) => ({
      rule: id,
      key: `${violation.file}|${violation.kind}|${violation.line}`,
      location: `${violation.file}:${violation.line}`,
      message:
        `${violation.kind}: ${violation.detail}. The current sales channel is resolved once, ` +
        `by the platform's own resolver, and read through \`getResolvedChannel()\` — a module ` +
        `that re-derives it answers a different question from the one the request asked ` +
        `(Constitution XII).`,
    })),
  );
};

/* -------------------------------------------------- default-language-prose */

/**
 * The owner ruling of 2026-09-01, clause 1: a module's own prose is English by
 * default.
 *
 * Unconditional, and the ledger is the **package's** — this repository's shards
 * are a statement about its own 46 sites and a stranger's package predates none
 * of them, so the analysis is handed no shard and the author's own
 * acknowledgements are applied by `ledger.ts` over every rule at once.
 *
 * Detection is Polish only, which is the rule's declared bound rather than this
 * host's: `DETECTED_LANGUAGES` is reconciled against the platform's shipped
 * languages on the `read:` line, so a third shipped language is a short walk
 * here exactly as it is in this repository.
 */
const defaultLanguageProse: PackageRuleHost = (layout) => {
  const id = 'check:default-language-prose';
  const entry = entryOf(id);
  const files = collectProseSources(layout.sourceRoot);
  // The rule's own membership predicate, not a `.ts` test: this walk prunes
  // `migrations` by design (an applied migration cannot be edited, so a ledger
  // entry over a literal in one would never drain), so a package that publishes
  // a `./migrations` layer must not be reported short for a layer the rule
  // excludes.
  const coverage = coverageOf(layout, files, (path) =>
    defaultLanguageProseOpens(path, layout.sourceRoot),
  );
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const languages = [...SUPPORTED_LANGUAGES];
  const detectable = languages.filter(
    (language) => language === 'en' || DETECTED_LANGUAGES.includes(language.split('-')[0] ?? ''),
  );
  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const result = checkDefaultLanguageProse({ sources, languages }, [], () => layout.moduleId);
  const readSize: ReadSizeInput = {
    prefix: '[default-language-prose]',
    files: sources.size,
    sites: result.classified,
    coverage: [
      coverage,
      { source: 'detected-languages', expected: languages.length, covered: detectable.length },
    ],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.violations.map((site) => ({
      rule: id,
      key: proseLedgerKey(site),
      location: `${site.file}:${site.line}`,
      message: `${site.kind}: ${site.language} prose in a ${site.placement} — ${site.text}`,
    })),
  );
};

/* ------------------------------------------------------- diacritic-folds */

/**
 * Issues #240 and #245 — the fold and the slug builder have one owner.
 *
 * The package is one population root, and `SHARED_FOLD_HELPER` is *right* to
 * match nothing here: a package has no exempt file. It imports `foldDiacritics`
 * and `slugify` from `@endora-commerce/contracts` like every other consumer,
 * which is exactly what the exemption exists to make true — so both ledgers are
 * empty and every finding is blocking.
 */
const diacriticFolds: PackageRuleHost = (layout) => {
  const id = 'check:diacritic-folds';
  const entry = entryOf(id);
  // One root, named after the package's own source directory, so the rule's
  // population predicate answers for a package-relative key exactly as it does
  // for a repo-relative one.
  const rootName = layout.keyOf(layout.sourceRoot);
  const roots = { [rootName]: 'the package under check — its whole source tree.' };

  const scanned: { path: string; source: string }[] = [];
  for (const file of collectFoldSources(layout.sourceRoot)) {
    const path = layout.keyOf(file);
    if (!foldsScannablePath(path, roots)) continue;
    scanned.push({ path, source: readFileSync(file, 'utf8') });
  }
  const coverage = coverageOf(
    layout,
    scanned.map((file) => join(layout.packageRoot, file.path)),
    // `layerExpectation` hands an **absolute** layer entry; the rule's predicate
    // reads the key namespace the walk keyed with, so it is asked in that one.
    (absolute) => foldsScannablePath(layout.keyOf(absolute), roots),
  );
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const result = checkDiacriticFolds(scanned, {}, {}, roots);
  const readSize: ReadSizeInput = {
    prefix: '[diacritic-folds]',
    files: result.scanned,
    sites: result.replaceSites,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.violations.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${finding.path}|${finding.literal}`,
      location: `${finding.path}:${finding.line}:${finding.column}`,
      message:
        `${finding.kind}: ${finding.literal}. Import \`foldDiacritics\` or \`slugify\` from ` +
        `\`@endora-commerce/contracts\` — the obvious one-liner reads as complete and is ` +
        `not: \`ł\` has no canonical decomposition, so NFD leaves it alone and the strip ` +
        `has nothing to remove.`,
    })),
  );
};

/* ------------------------------------------------------------- entry-scope */

/**
 * Feature 072 FR-020 — a non-HTTP entry point establishes its own scope.
 *
 * The subject is a `package.json` script running a source path, a worker, a
 * repeating timer or a `process.on` handler. A package with none of those has
 * nothing to scope, and the rule says so rather than reporting clean over a
 * population it never had (`exit-reduction.md` §2).
 */
const entryScope: PackageRuleHost = (layout) => {
  const id = 'check:entry-scope';
  const entry = entryOf(id);
  const files = collectEntryScopeSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, (path) => path.endsWith('.ts') && !path.endsWith('.d.ts'));
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const declared = declaredProgramsOf(layout);
  const sites = files.flatMap((file) =>
    findEntrySites(file, readFileSync(file, 'utf8'), declared, layout.keyOf),
  );
  if (sites.length === 0) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[entry-scope]',
    files: files.length,
    sites: sites.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    entryScopeViolations(sites, {}).map((site) => ({
      rule: id,
      key: entryScopeKeyOf(site),
      location: `${site.file}:${site.line}`,
      message:
        `${site.kind}/${site.construct} in \`${site.scheduler}\` establishes no scope. A ` +
        `non-HTTP entry point has no caller to answer, so it opens its own: call ` +
        `\`enterPlatformScope\` or \`enterSystemScope\` in the callback itself.`,
    })),
  );
};

/* ---------------------------------------------------------- kernel-boundary */

/**
 * Feature 072 D-32, rule A — an ORM relation stays inside its own module or
 * points at the platform.
 *
 * Rules B and C are the platform roots' and a package holds none; they are
 * declared unevaluated on this rule's line rather than counted zero.
 */
const kernelBoundary: PackageRuleHost = (layout) => {
  const id = 'check:kernel-boundary';
  const entry = entryOf(id);
  const files = collectRelationSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const hostResident = hostResidentOf(layout);
  const relationFiles = files.filter((file) =>
    RELATION_DECORATOR_HINT.test(readFileSync(file, 'utf8')),
  );
  const readSize: ReadSizeInput = {
    prefix: '[kernel-boundary]',
    files: files.length,
    sites: relationFiles.length,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const findings = relationFiles.flatMap((file) =>
    relationAnalyse(readFileSync(file, 'utf8'), file, hostResident),
  );

  return ran(
    id,
    readSize,
    findings.filter(isRelationViolation).map((finding) => ({
      rule: id,
      key: relationKey(finding),
      location: layout.keyOf(finding.file),
      message:
        `${finding.className}.${finding.property} (@${finding.decorator}) relates ` +
        `${finding.sourceOwner} -> ${finding.targetOwner}. A relation across a module ` +
        `boundary is a foreign key the ORM will create, in a schema neither module can be ` +
        `detached from (Constitution I). Reach the other module through its port instead.`,
    })),
  );
};

/* --------------------------------------------------------- platform-surface */

/**
 * D-160.8 — a module reaches only the platform surface the host publishes.
 *
 * The relative-specifier half is vacuous here and is declared vacuous rather
 * than counted zero: a module in a package reaches the host by **bare**
 * specifier only. The host package is the installed `@endora-commerce/platform`,
 * whose barrels this run reads; without it every host reach is `unreadable` and
 * no rule is reported clean on that basis.
 */
const platformSurface: PackageRuleHost = (layout) => {
  const id = 'check:platform-surface';
  const entry = entryOf(id);
  const files = collectPlatformSurfaceSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const host = installedPlatform(layout);
  if (host === null) {
    return unreadable(
      id,
      `\`@endora-commerce/platform\` is not installed beside this package, so the surface ` +
        `it publishes cannot be read and a reach into it cannot be judged. Install the ` +
        `platform — a shorter published set reports *fewer* findings, which is why this is ` +
        `a refusal rather than a clean run.`,
      null,
    );
  }

  // The package's tests join the population after the coverage floor, which is
  // about its production sources: a test is judged on the host subpaths it
  // names and on nothing else (issue #114).
  const sources = new Map(
    [...files, ...collectPlatformSurfaceTestSources(layout.sourceRoot)].map((file) => [
      layout.keyOf(file),
      readFileSync(file, 'utf8'),
    ]),
  );
  const readSize: ReadSizeInput = {
    prefix: '[platform-surface]',
    files: sources.size,
    coverage: [
      coverage,
      { source: 'platform-barrels', expected: host.barrels, covered: host.barrels },
    ],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const result = checkPlatformSurface(
    {
      sources,
      files: new Set(sources.keys()),
      surface: host.surface,
      moduleIdOf: () => layout.moduleId,
      canonicalTargetOf: (target: string) => target,
      host: host.package,
      platformSourceRoot: host.sourceRoot,
    },
    {},
  );

  return ran(
    id,
    readSize,
    result.violations.map((finding) => ({
      rule: id,
      key: platformSurfaceKeyOf(finding),
      location: `${finding.file}:${finding.line}`,
      message: `${finding.kind}: ${platformSurfaceRemedy(finding)}`,
    })),
  );
};

/* --------------------------------------------------------------- port-shape */

/**
 * D-97.3 and issue #192 — signals 1 and 2 on a published port.
 *
 * Signal 3 asks whether a module resolves a container name **no contract
 * publishes**, which needs the published surface of every installed peer; it is
 * declared unevaluated on the rule's own line. Both ledgers and both
 * platform-name sets are empty, which is what makes the two signals that do run
 * blocking.
 */
const portShape: PackageRuleHost = (layout) => {
  const id = 'check:port-shape';
  const entry = entryOf(id);
  const ports = layout.layers.find((layer) => layer.subpath === './ports');
  if (ports === undefined) return notApplicable(id, absentDeclaration(entry));

  const portFiles = collectPortShapeSources(ports.directory);
  const moduleFiles = collectPortShapeSources(layout.sourceRoot);
  const coverage = coverageOf(layout, moduleFiles, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const readSize: ReadSizeInput = {
    prefix: '[port-shape]',
    files: moduleFiles.length,
    sites: portFiles.length,
    coverage: [
      coverage,
      { source: 'ports-subpaths', expected: 1, covered: portFiles.length > 0 ? 1 : 0 },
    ],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const keyed = (list: readonly string[]): Map<string, string> =>
    new Map(list.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const result = checkPortShape({
    contracts: new Map(),
    modules: keyed(moduleFiles),
    modulePorts: keyed(portFiles),
    hostResidentModules: hostResidentOf(layout),
  });

  // Signal 1 only. Signal 2 compares a doc block's container name to the name
  // the port is **registered** under, and a port's provider is routinely another
  // module — `orders` publishes `PaymentPlacementApplyPort` and `payments`
  // registers it — so over one package every such port reads
  // `container-name-unregistered`. That is the state §5 of
  // `contracts/package-scope-layout.md` rules on: a port whose owner is not
  // installed is `unreadable` **for that edge**, never unowned, because the
  // wiring may be right and the map short. Both signals are declared on the
  // rule's own line rather than counted zero.
  return ran(
    id,
    readSize,
    result.findings.map((finding) => ({
      rule: id,
      key: `${finding.kind}|${finding.portName}|${finding.member}`,
      location: `${finding.file}:${finding.line}`,
      message:
        `${finding.kind}: ${finding.portName}.${finding.member} — feature detection through a ` +
        `port is impossible by construction. \`lazyPort\`'s proxy answers every property ` +
        `with a function, so \`if (port.maybe)\` is always true and the forward throws when ` +
        `the provider has none.`,
    })),
  );
};

/* ------------------------------------------------- entity-null-comparisons */

/**
 * Issue #3257 — a nullable column of a loaded entity compared with `null` alone.
 *
 * The package's own `tsconfig.json` says how its imports resolve. An import that
 * resolves to nothing is `unreadable` when a compared property has no type for
 * it: that is a package whose dependencies are not installed, not a clean one.
 */
const entityNullComparisons: PackageRuleHost = (layout) => {
  const id = 'check:entity-null-comparisons';
  const entry = entryOf(id);
  const files = collectEntityNullSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const configPath = join(layout.packageRoot, 'tsconfig.json');
  const result = checkEntityNullComparisons({
    sources: new Map(files.map((file) => [file, readFileSync(file, 'utf8')])),
    options: existsSync(configPath)
      ? readCompilerOptions(configPath)
      : {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
  });
  if (result.unresolvedImports.length > 0) {
    return unreadable(
      id,
      `a property compared with \`null\` has no type, and these imports resolve to nothing: ` +
        `${result.unresolvedImports.join(', ')}. Install the package's dependencies and run it again.`,
      null,
    );
  }
  const readSize: ReadSizeInput = {
    prefix: ENTITY_NULL_PREFIX,
    files: files.length,
    sites: result.sites,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.violations.map((found) => ({
      rule: id,
      key: entityNullKeyOf({ ...found, file: layout.keyOf(found.file) }),
      location: `${layout.displayOf(found.file)}:${found.line}`,
      message: describeEntityNullComparison(found),
    })),
  );
};

/* ------------------------------------------------------ transaction-context */

/**
 * Issue #200 — SQL written inside a transaction that does not run inside it.
 *
 * The subject is the package's backend sources, which is what an `exports`
 * subpath publishing them declares. The ledger argument is the **package's**,
 * never this repository's: `CONNECTION_LEVEL_SQL_IN_TRANSACTIONS` is a statement
 * about this tree's debt and a stranger's package predates none of it, so the
 * analysis is handed an empty map and the author's own acknowledgements are
 * applied later, by `ledger.ts`, over every rule at once.
 */
const transactionContext: PackageRuleHost = (layout) => {
  const id = 'check:transaction-context';
  const entry = entryOf(id);
  const files = collectTransactionSources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const readSize: ReadSizeInput = {
    prefix: '[transaction-context]',
    files: sources.size,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  const result = checkTransactionContext({ sources }, {});
  return ran(
    id,
    readSize,
    result.violations.map((escape) => ({
      rule: id,
      key: transactionKeyOf(escape),
      location: `${escape.file}:${escape.line}`,
      message:
        `[${escape.scope}/${escape.shape}/${escape.direction}] ${escape.statement} — a ` +
        `connection-level handle takes its own pooled connection, so this statement ` +
        `commits the moment it runs: the enclosing rollback cannot reach it and a read ` +
        `cannot see what the transaction has written. Use the EntityManager's own ` +
        `\`em.execute(sql, params)\`, which passes the transaction context and is ` +
        `identical outside a transaction.`,
    })),
  );
};

/* ----------------------------------------------------- query-builder-scope */

/**
 * A query builder over a tenant-scoped entity applies the entity filters, or
 * says why it does not. An entity of another package is not among the sources
 * read here, so a builder over one is judged as over a scoped entity.
 */
const queryBuilderScope: PackageRuleHost = (layout) => {
  const id = 'check:query-builder-scope';
  const entry = entryOf(id);
  const files = walkEntitySources(layout.sourceRoot);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entry));

  const sources = new Map(files.map((file) => [layout.keyOf(file), readFileSync(file, 'utf8')]));
  const classifications = classificationsOf(
    [...sources].flatMap(([file, text]) => (ENTITY_DECORATOR_HINT.test(text) ? analyzeEntitySource(text, file) : [])),
  );
  const result = checkQueryBuilderScope({ sources, classifications });
  const readSize: ReadSizeInput = {
    prefix: QUERY_BUILDER_PREFIX,
    files: sources.size,
    sites: result.sites,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  return ran(
    id,
    readSize,
    result.findings.map((found) => ({
      rule: id,
      key: queryBuilderKeyOf(found),
      location: `${found.file}:${found.line}`,
      message: describeQueryBuilderFinding(found),
    })),
  );
};

/** `[<package-relative source root>] -> <module id>`, the attribution a package declares. */
function hostResidentOf(layout: PackageLayout): ReadonlyMap<string, string> {
  return new Map([[layout.keyOf(layout.sourceRoot), layout.moduleId]]);
}

/**
 * The `package.json` scripts that run a source path — `check:entry-scope`'s
 * second population source (issue #228), spelled the same way its keys are.
 */
function declaredProgramsOf(layout: PackageLayout): ReadonlySet<string> {
  try {
    const manifest = JSON.parse(
      readFileSync(join(layout.packageRoot, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };
    return new Set(
      declaredProgramEntryPoints(JSON.stringify({ scripts: manifest.scripts ?? {} })),
    );
  } catch {
    return new Set();
  }
}

/**
 * The installed `@endora-commerce/platform`, its published barrels and the
 * surface they declare — or `null` when it is not installed.
 *
 * `check:platform-surface` refuses rather than degrades on its absence, because
 * a shorter published set reports *fewer* findings: the obvious repair for a
 * finding is to widen the barrel, and the whole of D-160.8 is that the barrel is
 * not widened quietly.
 */
function installedPlatform(layout: PackageLayout): {
  readonly package: HostPackage;
  readonly surface: PlatformSurface;
  readonly sourceRoot: string;
  readonly barrels: number;
} | null {
  const dir = join(layout.packageRoot, 'node_modules', '@endora-commerce', 'platform');
  if (!isFile(join(dir, 'package.json'))) return null;
  let manifest: { name?: string; exports?: Record<string, unknown> };
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as typeof manifest;
  } catch {
    return null;
  }
  const name = manifest.name;
  if (typeof name !== 'string') return null;

  const barrelSources = new Map<string, string>();
  const barrelTargets = new Map<string, string>();
  for (const subpath of PUBLISHED_SUBPATHS) {
    const source = join(dir, 'src', subpath, 'index.ts');
    if (!isFile(source)) continue;
    barrelSources.set(barrelKeyOf(subpath), readFileSync(source, 'utf8'));
    barrelTargets.set(subpath, barrelKeyOf(subpath));
  }
  if (barrelSources.size === 0) return null;
  // The installed host's own `exports` map, which declares more than the five
  // barrels: `./composition` is host composition surface no module may name
  // (D-160.14), and telling its author that the map "refuses the path at
  // resolution time" would be false — it resolves.
  const declaredSubpaths = new Set(
    Object.keys(manifest.exports ?? {})
      .filter((key) => key.startsWith('./') && key !== './package.json')
      .map((key) => key.slice(2)),
  );

  const surface = publishedSurface(barrelSources, (fromKey, specifier) =>
    resolvePlatformTarget(fromKey, specifier, dir),
  );
  return {
    package: { name, subpathTargets: barrelTargets, declaredSubpaths },
    surface,
    sourceRoot: 'src',
    barrels: barrelSources.size,
  };
}

/** A barrel's relative specifier, resolved against the installed platform's sources. */
function resolvePlatformTarget(fromKey: string, specifier: string, dir: string): string | null {
  const from = join(dir, 'src', fromKey.replace(/^src\//, ''));
  for (const candidate of [
    resolve(dirname(from), `${specifier.replace(/\.js$/, '')}.ts`),
    resolve(dirname(from), specifier.replace(/\.js$/, ''), 'index.ts'),
  ]) {
    if (isFile(candidate)) return posixKey(relative(dir, candidate));
  }
  return null;
}

function posixKey(path: string): string {
  return path.split(sep).join('/');
}

/* ------------------------------------------------------------------ helpers */

/** One palette action, as the emitted manifest declares it. */
interface EmittedAction {
  readonly id: string;
  readonly targetRoute: string;
  /** One code, or a list any one of which suffices (issue #3451). */
  readonly requiredPermission?: string | readonly string[];
}

/** The manifest shape this run reads out of the package's root export. */
interface EmittedManifest {
  readonly bundlesDir: string | null;
  readonly actions: readonly EmittedAction[];
  /**
   * `true` when the manifest declares `activation.nonDeactivatable`.
   *
   * Read as a literal `true`, so anything else — a computed value, an absent
   * block — reads as *switchable*, which widens a population rather than
   * narrowing one. A caller that guesses wrong in this direction over-reports;
   * the other direction goes quietly blind.
   */
  readonly nonDeactivatable: boolean;
}

/**
 * The module manifest, read where the **platform** reads it.
 *
 * A rule whose subject is something the platform *loads* reads the emitted file
 * — that is not a shortcut, it is the only thing a published package has, and
 * answering from source would make this command's verdict differ from the
 * platform's, which is the one thing a conformance command must not do
 * (`contracts/package-scope-layout.md` §4). The artefact's currency is decided
 * first: a source strictly newer than its emitted target is `stale-artefact`,
 * and is never answered from source as a convenience.
 *
 * It is read as **text through the compiler API** rather than `await import`ed,
 * for two reasons and not one. A host is synchronous, which is Phase 1's shape
 * and the reason the whole estate can be iterated in one pass; and an import
 * evaluates whatever the artefact's own import graph reaches, which for a module
 * is the platform an author may not have installed. Reading literal AST nodes
 * costs the same discipline every analysis in this estate already keeps.
 *
 * **One reader, and it fails closed.** A field it cannot read as a literal is
 * `null` / absent rather than guessed at, and the rule that needs it reports
 * `unreadable` — never a clean run over a manifest this run could not see.
 */
function readEmittedManifest(layout: PackageLayout): EmittedManifest | null {
  const root = layout.layers.find((layer) => layer.subpath === '.');
  if (root === undefined) return null;
  const artefact = join(layout.packageRoot, ...root.target.replace(/^\.\//, '').split('/'));
  try {
    const artefactStat = statSync(artefact);
    const sourceStat = statSync(root.entry);
    if (sourceStat.mtimeMs > artefactStat.mtimeMs) return null;
  } catch {
    return null;
  }

  const sf = ts.createSourceFile(
    artefact,
    readFileSync(artefact, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  let bundlesDir: string | null = null;
  let nonDeactivatable = false;
  const actions: EmittedAction[] = [];

  const literal = (node: ts.Node | undefined): string | null =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
  const property = (
    object: ts.ObjectLiteralExpression,
    name: string,
  ): ts.Expression | undefined =>
    object.properties.find(
      (member): member is ts.PropertyAssignment =>
        ts.isPropertyAssignment(member) &&
        (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
        member.name.text === name,
    )?.initializer;

  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const dir = literal(property(node, 'bundlesDir'));
      if (dir !== null) bundlesDir = dir;
      const activation = property(node, 'activation');
      if (activation !== undefined && ts.isObjectLiteralExpression(activation)) {
        const locked = property(activation, 'nonDeactivatable');
        if (locked !== undefined && locked.kind === ts.SyntaxKind.TrueKeyword) {
          nonDeactivatable = true;
        }
      }
      const declared = property(node, 'actions');
      if (declared !== undefined && ts.isArrayLiteralExpression(declared)) {
        for (const element of declared.elements) {
          if (!ts.isObjectLiteralExpression(element)) continue;
          const actionId = literal(property(element, 'id'));
          const targetRoute = literal(property(element, 'targetRoute'));
          if (actionId === null || targetRoute === null) continue;
          const requiredNode = property(element, 'requiredPermission');
          // A list is read only when every member is a literal; anything else
          // reads as absent, as an unreadable single code does.
          const required =
            requiredNode !== undefined && ts.isArrayLiteralExpression(requiredNode)
              ? requiredNode.elements.map((member) => literal(member))
              : literal(requiredNode);
          const readable =
            required === null || (Array.isArray(required) && required.some((code) => code === null))
              ? null
              : (required as string | string[]);
          actions.push({
            id: actionId,
            targetRoute,
            ...(readable === null ? {} : { requiredPermission: readable }),
          });
        }
      }
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);

  return { bundlesDir, actions, nonDeactivatable };
}

/**
 * Every file under `dir`, with the rule's own declared directory prunes applied.
 *
 * The prune is for speed and the population is {@link isScannablePath}'s, which
 * is the rule — one decision, taken in one place, exactly as the repository
 * host's walk takes it.
 */
function walkEverything(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIPPED_DIRECTORIES[name] !== undefined) continue;
    const full = join(dir, name);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walkEverything(full, out);
    else if (stat.isFile()) out.push(full);
  }
  return out;
}

/**
 * Every rule with a package-scope host in this build.
 *
 * `check-inventory.test.ts` reconciles this map against the estate manifest:
 * an entry declaring `host: 'built'` with no host here fails, and a host with no
 * such entry fails too (`data-model.md` §1, invariant 4).
 */
/* ------------------------------ entity-tenant-classification (Phase 3) */

/** A declared layer's emitted target, and what stopped it being read. */
interface ArtefactState {
  readonly layer: DeclaredLayer;
  readonly artefact: string;
  readonly state: 'current' | 'absent' | 'stale';
}

/**
 * Every declared layer's artefact, with its currency decided.
 *
 * Decided per layer rather than for the package as a whole, because the two
 * refusals name different remedies: `absent` says *build the package*, `stale`
 * says *rebuild it*, and answering either from source would make this command's
 * verdict differ from the platform's (§4).
 */
function artefactStates(layout: PackageLayout): readonly ArtefactState[] {
  return layout.layers.map((layer) => {
    const artefact = join(layout.packageRoot, ...layer.target.replace(/^\.\//, '').split('/'));
    let state: ArtefactState['state'];
    try {
      const artefactStat = statSync(artefact);
      const sourceStat = statSync(layer.entry);
      state = sourceStat.mtimeMs > artefactStat.mtimeMs ? 'stale' : 'current';
    } catch {
      state = 'absent';
    }
    return { layer, artefact, state };
  });
}

/**
 * Principle XI's out-of-tree instrument, and the reason Phase 3 exists.
 *
 * The subject is *the entity classes this package hands the ORM*, so the read is
 * the **artefact** (§4) — the platform composes a module package through its
 * published output, and a rule that answered from source would pass a build that
 * dropped the decorators, which is precisely the silence this rule exists to
 * remove.
 *
 * ## Which subpath, derived rather than spelled
 *
 * Nothing here spells `./backend`. The subpath that publishes entity classes is
 * *the one whose artefact declares an `entities` array* — the package's own
 * statement about itself, and the estate's own words for the declaration
 * (`subjectDeclaration`). A package whose artefacts declare none publishes no
 * entity class and is `not-applicable`; a package with an artefact this run
 * could not read is `unreadable`, because the layer it could not read is a layer
 * that might have been the one.
 *
 * ## The floor is the composition's own list
 *
 * `entities` is a finer and more independent author than the layer count: the
 * walk deliberately reaches exactly one layer, so a per-layer expectation would
 * read `1/1` by construction — the tautology §3 refuses. `declared-entities`
 * compares the classes the walk classified against the classes the composition
 * hands the ORM, and a short answer is a refusal. That is also the guard on the
 * emit shape itself: if TypeScript's decorator lowering changed, this walk would
 * classify nothing and the token would say so, rather than the run reporting
 * every entity classified over an artefact it could not read.
 */
const entityTenantClassification: PackageRuleHost = (layout) => {
  const id = 'check-entity-tenant-classification';
  const entry = entryOf(id);
  if (layout.layerRefusal !== null) return unreadable(id, layout.layerRefusal, null);

  const states = artefactStates(layout);
  const stale = states.filter((state) => state.state === 'stale');
  if (stale.length > 0) {
    return unreadable(
      id,
      `the source behind ${stale
        .map((state) => state.layer.subpath)
        .join(', ')} is newer than the artefact the platform would load, so what this run read ` +
        `is not what the platform reads. Rebuild the package; this rule is never answered from ` +
        `source as a convenience.`,
      null,
    );
  }
  const absent = states.filter((state) => state.state === 'absent');
  if (absent.length > 0) {
    return unreadable(
      id,
      `${absent
        .map((state) => state.layer.subpath)
        .join(', ')} is declared in the \`exports\` map and its target is not on disk, so the ` +
        `subpath that publishes this package's entity classes may be one this run could not ` +
        `open. Build the package (\`pnpm run build\` in its directory).`,
      null,
    );
  }

  const publishing = states
    .map((state) => ({
      state,
      declared: declaredEntityClasses(readFileSync(state.artefact, 'utf8'), state.artefact),
    }))
    .find((candidate) => candidate.declared.length > 0);
  if (publishing === undefined) return notApplicable(id, absentDeclaration(entry));

  const files = walkEmitted(dirname(publishing.state.artefact));
  const findings = analyzeEmittedFiles(files);
  const classified = new Set(findings.map((finding) => finding.className));
  const readSize: ReadSizeInput = {
    prefix: TENANT_PREFIX,
    files: files.length,
    sites: findings.length,
    coverage: [
      {
        source: 'declared-entities',
        expected: publishing.declared.length,
        covered: publishing.declared.filter((name) => classified.has(name)).length,
      },
    ],
  };
  const short = readSizeRefusal(readSize);
  if (short !== null) {
    return unreadable(
      id,
      `${short.message}. The classes this package's composition hands the ORM are the ` +
        `independent second author here: ${publishing.declared
          .filter((name) => !classified.has(name))
          .join(', ')} could not be read out of the artefact.`,
      readSize,
    );
  }

  const outcome = classifyFindings(findings);
  return ran(
    id,
    readSize,
    [...outcome.unclassified, ...outcome.multiple].map((finding) => ({
      rule: id,
      key: `${layout.moduleId}|${finding.className}`,
      location: layout.keyOf(finding.file),
      message: tenantRemedy(finding),
    })),
  );
};

/* --------------------------------------------- entry-presence (Phase 3) */

/**
 * Constitution XVII's hardest seam: an entry point nothing can catch a throw
 * from decides presence *before* it works.
 *
 * ## Unconditional, and that is a correction
 *
 * The estate filed this rule's subject as *"module manifest declaring an
 * activation control"*, and a host built on that reading would have answered
 * `not-applicable` for a `nonDeactivatable` package. It is wrong, and the rule's
 * own input says so: `lockedModules` takes a module's **boot hooks** out of the
 * population and leaves its **timers** in — `_lifecycle`'s lease heartbeat is
 * ledgered rather than exempted, which is only meaningful because a locked
 * module's timers are still judged. So the declaration is corrected to `null`
 * and the manifest decides an *exemption*, not applicability.
 *
 * ## The manifest is read where it can be, and its absence over-reports loudly
 *
 * `lockedModules` defaults to empty on purpose: forgetting it widens the
 * population rather than narrowing it, so a caller that cannot read the manifest
 * over-reports instead of going quietly blind. A package whose artefact is not
 * current therefore still gets a run — the rule's subject is source text — and
 * the `locked-owner-exemption` signal is printed on its own line, because a
 * finding an author cannot reproduce is one they learn to ignore (§5.1). Where
 * the manifest *is* read the signal is dropped, which is what makes its presence
 * mean something.
 *
 * ## The ledger
 *
 * The repository's two ledgers are not consulted: they are entries about *these*
 * modules and a third-party package is in none of them. The package's own ledger
 * is applied by the frame, one layer up, exactly as for every other rule.
 */
const entryPresence: PackageRuleHost = (layout) => {
  const id = 'check:entry-presence';
  const files = collectPresenceFiles([layout.sourceRoot]);
  const coverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(coverage)) return unreadable(id, coverage.refusal, null);
  if (coverage === null) return notApplicable(id, absentDeclaration(entryOf(id)));

  // Keyed **relative to the source root**, which is what the repository host's
  // keys are relative to (`modules/<id>/…` under `src/`). The analysis attributes
  // a file to a module through `moduleOf`, whose second source matches on the
  // tail after the last `/src/` — so a package-relative key would hand it
  // `/src/src/backend/…` and it would attribute nothing, and the rule would
  // report `violations=0` over every package for ever.
  const sources = new Map(
    files.map((file) => [posixKey(relative(layout.sourceRoot, file)), readFileSync(file, 'utf8')]),
  );
  const readSize: ReadSizeInput = {
    prefix: '[entry-presence]',
    files: sources.size,
    coverage: [coverage],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;

  // Every top-level name under the source root belongs to this one module — the
  // package half of `module-roots`' own derivation (D-142: identity is
  // `endora.id`, never a directory name), taken off the walk rather than spelled.
  const hostResidentModules = new Map<string, string>();
  for (const key of sources.keys()) {
    const [head] = key.split('/');
    if (head !== undefined && head.length > 0) hostResidentModules.set(head, layout.moduleId);
  }

  const manifest = readEmittedManifest(layout);
  const result = checkEntryPresence(
    {
      sources,
      lockedModules:
        manifest !== null && manifest.nonDeactivatable ? new Set([layout.moduleId]) : new Set(),
      hostResidentModules,
    },
    {},
  );

  const outcome = ran(
    id,
    readSize,
    result.violations.map((finding) => ({
      rule: id,
      key: presenceKeyOf(finding),
      location: `${layout.keyOf(join(layout.sourceRoot, finding.file))}:${finding.line}`,
      message: presenceRemedy(finding),
    })),
  );
  // The exemption was derived, so the degradation does not apply to this run.
  if (manifest !== null) return { ...outcome, unevaluatedSignals: [] };
  return outcome;
};

/* ------------------------------------------------ port-catches (Phase 3) */

/**
 * A `catch` around a gated-port call may not swallow the module's presence
 * answer — Constitution XVII at the one seam where the throw has somewhere to go
 * and gets eaten anyway.
 *
 * ## The peer owner map is not optional here, and the measurement says why
 *
 * The analysis admits `lazyPort(ctx, '<name>')` as a port only when `<name>` is
 * in its owner map, and that map is built from `di.providePort` in the **owner's**
 * composing file. So a consuming package seeds nothing on its own. Over this
 * repository's module packages: 226 sites attributed to 41 packages by the
 * whole-tree run, **19** in 10 packages when each is analysed alone, and **31 of
 * the 41 lose every site** — the four PIM connectors and `product_feeds` among
 * them. {@link readPeerOwners} is the input that closes it, out of the installed
 * and workspace peers, synchronously and with no new dependency.
 *
 * ## `sources=owners:<n>/<m>`, and the floor that comes with it
 *
 * The estate's idiom for *"I read n of the m things I needed"* is the `read:`
 * line's `sources=` token, and this rule's `m` is the number of gated-port names
 * the package **writes** ({@link resolvedPortNames}) — a denominator the package
 * itself authors, independent of any owner map. `n` is how many of those an owner
 * could be found for. A reader, and a later ratchet, can then see a partially
 * resolved run for what it is instead of taking a caveat in prose on trust.
 *
 * The floor falls out of the same idiom rather than being bolted on: **`n === 0`
 * with `m > 0` is `unreadable`**, because a run that resolved none of the names
 * it was asked to resolve has judged nothing — which is `read-size.ts`'
 * `read-nothing` refusal one granularity in, and the same refusal the repository
 * host makes about an owner map that resolved zero. A package that writes no
 * `lazyPort` name at all has nothing to resolve and is not short: `m === 0` is
 * `ran`, and the token is omitted rather than printed `0/0`.
 *
 * ## `OWNER LOCKED` still over-reports, and still says so
 *
 * The estate's `owner-locked-merge` signal is unchanged and is printed whenever
 * the peers' **manifests** were not read — which is every package-scope run,
 * because `readPeerOwners` reads registrations out of artefacts and locks out of
 * manifests are a separate question. Absent, a locked owner's site reads as a
 * violation rather than as retired: over-reporting, the safe direction, declared.
 */
const portCatches: PackageRuleHost = (layout) => {
  const id = 'check:port-catches';
  const files = collectPortCatchFiles([layout.sourceRoot]);
  const layerCoverage = coverageOf(layout, files, opensTypeScript);
  if (isRefusal(layerCoverage)) return unreadable(id, layerCoverage.refusal, null);
  if (layerCoverage === null) return notApplicable(id, absentDeclaration(entryOf(id)));

  // Keyed relative to the source root, for the same reason `check:entry-presence`
  // is: `moduleOf` matches on the tail after the last `/src/`, and a
  // package-relative key would attribute every file to no module.
  const sources = new Map(
    files.map((file) => [posixKey(relative(layout.sourceRoot, file)), readFileSync(file, 'utf8')]),
  );
  const hostResidentModules = new Map<string, string>();
  for (const key of sources.keys()) {
    const [head] = key.split('/');
    if (head !== undefined && head.length > 0) hostResidentModules.set(head, layout.moduleId);
  }

  const peers = readPeerOwners(layout);
  const written = resolvedPortNames(sources);
  const attributed = [...written].filter(
    (name) => peers.portOwners.has(name) || ownProvidedNames(sources).has(name),
  );

  const coverage: ReadCoverage[] = [layerCoverage];
  if (written.size > 0) {
    coverage.push({ source: 'owners', expected: written.size, covered: attributed.length });
  }
  const readSize: ReadSizeInput = {
    prefix: '[port-catches]',
    files: sources.size + peers.filesRead,
    coverage,
  };

  // **The `owners` token is printed but is deliberately not put through the
  // short-walk refusal**, and the distinction is the whole of the owner-map
  // ruling. `read-size.ts` refuses any `covered < expected`, which would make a
  // package with one unresolved peer lose the rule entirely — fail-closed in the
  // wrong dimension, trading a small honest gap for a total blind spot, and for a
  // package reaching another paid module that is the common case. So the layer
  // walk keeps the standard refusal, and `owners` carries its own floor:
  //
  //   * `covered > 0` → `ran`, with the fraction stating its own incompleteness
  //     in a form something can ratchet on later;
  //   * `covered === 0` with `expected > 0` → `unreadable`, because a run that
  //     attributed none of the names it was asked to attribute has judged
  //     nothing. That is `read-nothing` one granularity in, and the same refusal
  //     the repository host makes about an owner map that resolved zero;
  //   * `expected === 0` → nothing to resolve, token omitted, never `0/0`.
  const short = readSizeOrShortWalk(id, { ...readSize, coverage: [layerCoverage] });
  if (!short.ok) return short.result;

  const unattributed = [...written].filter((name) => !attributed.includes(name));
  // **The floor is "no owner map was read", not "these names did not resolve",
  // and the difference is five false refusals.** Built the second way first, and
  // measured: `audit_logs`, `google_tag_manager`, `linkedin_ads`, `meta_ads` and
  // `prompt_actions` each resolve exactly one gated name, `settingsReadPort` —
  // which the **platform** owns (`compose-app.ts` contributes it), not an
  // uninstalled module. All five refused, and the remedy they printed, *install
  // the owning module*, named work an author cannot do and does not need to.
  //
  // **The wrong remedy was worse than the wrong verdict.** A refusal telling an
  // author to install a module they do not need and cannot identify is a worse
  // outcome than a `ran` line that states what it could not attribute — the first
  // sends them looking for something that is not missing, the second tells them
  // exactly what this run did and did not judge. That is §5.1's failure, where a
  // finding an author cannot reproduce is one they learn to ignore, and it is the
  // reason the floor moved rather than the verdict being softened.
  //
  // So the refusal is the honest analogue of `read-nothing`: the run consulted an
  // owner map and the map was **empty**. That keeps the fixture case — a package
  // resolving a peer's port with no peer installed anywhere — and drops all five
  // false ones, because those runs read 174 owners and simply do not own this
  // name between them.
  //
  // **What this leaves, stated rather than discovered:** a package whose every
  // resolved name belongs to an uninstalled *module*, in a tree that has other
  // peers, reads `owners:0/1` on a `ran` line rather than refusing. It is printed
  // and named, not silent. Closing it properly means deriving the platform's own
  // registrations — `PLATFORM_OWNED_NAMES` is today a curated list because
  // `compose-app.ts` registers them through `contribute({ … })`, which neither
  // `registeredNames` nor `providedPortNames` recognises — and that recogniser is
  // the next thing to build here, not a weakening to accept for ever.
  if (written.size > 0 && attributed.length === 0 && peers.portOwners.size === 0) {
    return unreadable(
      id,
      `this package resolves ${written.size} gated port name(s) — ${unattributed.join(', ')} — ` +
        `and no owner map could be read at all: no module package was found installed beside ` +
        `it or in a workspace with it. The analysis admits none of those calls as a port, so ` +
        `every \`catch\` around one is unjudged. That is not clean: install the modules that ` +
        `own them, or read this rule as not having run.`,
      readSize,
    );
  }

  const result = checkPortCatches(
    { sources, hostResidentModules, peerOwners: peers.portOwners },
    {},
  );

  const findings: Finding[] = result.violations.map((finding) => ({
    rule: id,
    key: portCatchKeyOf(finding),
    location: `${layout.keyOf(join(layout.sourceRoot, finding.file))}:${finding.line}`,
    message:
      `a \`catch\` around \`${finding.port}\` (${finding.form}) swallows ` +
      `\`ModuleDisabledError\`, so a switched-off owner reads as "no data" instead of "this ` +
      `capability is off" (Constitution XVII). Delete it if it was only defensive, move the ` +
      `degrade into the port's return type, or keep it and add ` +
      `\`rethrowIfModuleDisabled(error)\`.`,
  }));

  const outcome = ran(id, { ...readSize, sites: result.total }, findings);
  if (unattributed.length === 0) return outcome;
  // Partially resolved. The fraction is already on the `read:` line; this names
  // the ones, because "owners:3/5" does not tell an author which two to install.
  return {
    ...outcome,
    explanation:
      `${unattributed.length} of the ${written.size} gated port name(s) this package resolves ` +
      `could not be attributed to an owner — ${unattributed.join(', ')}. Each is either a ` +
      `module you have not installed or a name the platform itself registers, and this run ` +
      `cannot tell those apart; a \`catch\` around one of them is unjudged rather than clean.`,
  };
};

/** The gated port names the package's **own** composing files provide. */
function ownProvidedNames(sources: ReadonlyMap<string, string>): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [file, text] of sources) {
    if (!declaresRegisterModule(text)) continue;
    for (const name of providedPortNames(text, file)) names.add(name);
  }
  return names;
}

/* -------------------------------------------------------- extensible-tables */

/**
 * `specs/178-extensible-columns/` FR-072 over one module package: no migration
 * of a module owning an extensible table rebuilds it. The subject is derived
 * from the published bindings, so a package whose module owns none is
 * `not-applicable` with the sentence saying why; one that owns some and ships
 * no migration source is `unreadable` — every extensible table is created by a
 * migration of its owner.
 */
const extensibleTables: PackageRuleHost = (layout) => {
  const id = 'check:extensible-tables';
  const entry = entryOf(id);
  const bindings = publishedBindings().filter((binding) => binding.ownerModuleId === layout.moduleId);
  if (bindings.length === 0) return notApplicable(id, absentDeclaration(entry));

  const directory = join(layout.sourceRoot, 'migrations');
  let names: string[] = [];
  try {
    names = readdirSync(directory).sort();
  } catch {
    names = [];
  }
  const files = names
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'index.ts')
    .map((name) => join(directory, name));
  if (files.length === 0) {
    return unreadable(
      id,
      `module "${layout.moduleId}" owns ${bindings.map((binding) => `"${binding.table}"`).join(', ')}, which ` +
        `every instance creates from its migrations, and no migration source was found under ` +
        `${layout.keyOf(directory)}. Supply the sources, or this rule has nothing to judge.`,
      null,
    );
  }
  const result = checkExtensibleTables({
    migrations: new Map(
      files.map((file) => [layout.keyOf(file), { moduleId: layout.moduleId, text: readFileSync(file, 'utf8') }]),
    ),
    bindings,
    owners: null,
  });
  const readSize: ReadSizeInput = {
    prefix: '[extensible-tables]',
    files: result.files,
    sites: result.sites,
    coverage: [{ source: 'extensible-owners', expected: result.owners.expected, covered: result.owners.covered }],
  };
  const short = readSizeOrShortWalk(id, readSize);
  if (!short.ok) return short.result;
  const findings: Finding[] = result.findings.map((finding) => ({
    rule: id,
    key: `${finding.location.replace(/:\d+$/, '')}:${finding.table}`,
    location: finding.location,
    message: finding.message,
  }));
  return ran(id, readSize, findings);
};

/* ------------------------------------------------------- merge-participation */

/**
 * The manifest's `merge.participates` and `extends`, read as literal AST nodes
 * from the emitted manifest — the file the platform composes — under the same
 * currency rule as {@link readEmittedManifest}. `null` when the artefact is
 * stale or a declaration is not written in literals: fail closed, never a guess.
 */
function readEmittedMergeDeclarations(layout: PackageLayout): {
  readonly participations: NonNullable<ManifestMergeDeclarations['participations']>;
  readonly sideTables: NonNullable<ManifestMergeDeclarations['sideTables']>;
} | null {
  const root = layout.layers.find((layer) => layer.subpath === '.');
  if (root === undefined) return null;
  const artefact = join(layout.packageRoot, ...root.target.replace(/^\.\//, '').split('/'));
  try {
    if (statSync(root.entry).mtimeMs > statSync(artefact).mtimeMs) return null;
  } catch {
    return null;
  }
  const { participations, sideTables } = mergeDeclarationsFromManifest(readFileSync(artefact, 'utf8'), artefact);
  return participations === null || sideTables === null ? null : { participations, sideTables };
}

/**
 * `specs/192-organization-merge/` FR-045 over one module package: every
 * persisted reference to a mergeable record its own entities hold is declared,
 * with a disposition, by its own manifest's `merge.participates`. The
 * population is the package's own `@Entity()` sources; a package that persists
 * nothing has no subject. There is no pending ledger at this scope — a
 * reference the repository ledgers is a finding here, which is the truth
 * about the package.
 */
const mergeParticipation: PackageRuleHost = (layout) => {
  const id = 'check:merge-participation';
  const files = walkEverything(layout.sourceRoot).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith('.d.ts'),
  );
  const candidates: (PolymorphicCandidate & { moduleId: string })[] = [];
  const population = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    if (!ENTITY_HINT.test(text)) return [];
    for (const candidate of polymorphicCandidatesFromSource(text, file)) candidates.push({ moduleId: layout.moduleId, ...candidate });
    return persistedEntitiesFromSource(text, file).map((entity) => ({ moduleId: layout.moduleId, ...entity }));
  });
  if (population.length === 0) {
    return notApplicable(id, 'the package declares no persisted entity, so no row of it can reference a mergeable record');
  }
  const declared = readEmittedMergeDeclarations(layout);
  if (declared === null) {
    return unreadable(
      id,
      "the module manifest's `merge.participates` or `extends` could not be read as literals at the package's root `exports` " +
        'target. Build the package, and write the declaration as literal objects.',
      null,
    );
  }
  const declarations = declared.participations.map((participation) => ({ moduleId: layout.moduleId, ...participation }));
  const sideTables = declared.sideTables.map((side) => ({ moduleId: layout.moduleId, ...side }));
  const result = checkMergeParticipation({ population, declarations, sideTables });
  const readSize: ReadSizeInput = {
    prefix: '[merge-participation]',
    files: files.length,
    sites: result.sites,
    coverage: [{ source: 'entities', expected: population.length, covered: population.length }],
  };
  const findings: Finding[] = result.findings.map((finding) => ({
    rule: id,
    key: `${finding.kind}:${finding.entity}.${finding.property}`,
    location: `${finding.entity}.${finding.property}`,
    message: finding.message,
  }));
  // Issue #2070: a reference behind a discriminator is advised, never a finding.
  const advisories: Finding[] = polymorphicReferenceAdvisories({ candidates, declarations }).map((advisory) => ({
    rule: id,
    key: `${advisory.kind}:${advisory.entity}.${advisory.property}`,
    location: `${advisory.entity}.${advisory.property}`,
    message: advisory.message,
  }));
  const outcome = ran(id, readSize, findings);
  return advisories.length > 0 ? { ...outcome, advisories } : outcome;
};

export const PACKAGE_HOSTS: ReadonlyMap<string, PackageRuleHost> = new Map<
  string,
  PackageRuleHost
>([
  ['channel:resolution', channelResolution],
  ['check-entity-tenant-classification', entityTenantClassification],
  ['check:block-renderers', blockRenderers],
  ['check:bundle-pairing', bundlePairing],
  ['check:command-coverage', commandCoverage],
  ['check:container-imports', containerImports],
  ['check:default-language-prose', defaultLanguageProse],
  ['check:entity-decorators', entityDecorators],
  ['check:entry-presence', entryPresence],
  ['check:diacritic-folds', diacriticFolds],
  ['check:entry-scope', entryScope],
  ['check:extensible-tables', extensibleTables],
  ['check:kernel-boundary', kernelBoundary],
  ['check:merge-participation', mergeParticipation],
  ['check:module-layers', moduleLayers],
  ['check:nul-bytes', nulBytes],
  ['check:platform-surface', platformSurface],
  ['check:port-catches', portCatches],
  ['check:port-shape', portShape],
  ['check:queue-names', queueNames],
  ['check:subscribe-seam', subscribeSeam],
  ['check:entity-null-comparisons', entityNullComparisons],
  ['check:query-builder-scope', queryBuilderScope],
  ['check:transaction-context', transactionContext],
]);
