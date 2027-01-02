/**
 * The deployment divergence report — the derivation, the seam classification and
 * the findings (`specs/107-override-report-and-ladder/contracts/divergence-report.md`).
 *
 * ## Why this is in the package, and not in either application
 *
 * The walk is the TypeScript compiler API over a deployment's own overlay tree.
 * It was `backend/scripts/lib/divergence.ts` until
 * `specs/110-instance-repository/` T138a, which no client can reach: a scaffolded
 * instance has an `apps/<deployment>/` tree of its very own — that is what
 * `instance-tree.md` §2.2 writes it for — and no way whatever to render a report
 * over it. That is `docs-artefacts.ts`' story one artefact family over, and
 * R3.5's answer is the same one: *"one generator, one derivation … never a
 * second implementation"*, with the **population** as the parameter.
 *
 * It stayed out of `backend/src/**` for a reason that has not changed:
 * `typescript` is a devDependency and `backend/src/**` is compiled into the
 * production image (D-165), so an analysis imported from there would make the
 * compiler a runtime dependency of every instance. The package has the compiler
 * as a declared `dependency` and is a `devDependency` of the instance, which is
 * where an analysis of a tree belongs.
 *
 * ## Everything in here is pure over its input, and that is what made the move a
 * relocation
 *
 * {@link deriveDivergence} takes the deployment's sources, the route table, the
 * owner map, the declaration and `ModuleContext`'s members. Not one of the five
 * is walked for here. The two hosts differ only in how each is assembled —
 * `backend/scripts/generate-divergence.ts` from this repository's module layout,
 * platform sources and composition roots, `generate/divergence.ts` from the
 * packages an instance installed — and `divergence-artefacts.ts` is where the
 * assembly the two share lives.
 *
 * ## The one absolute rule
 *
 * Every subject is read as a **literal**: a string literal, a template literal
 * with no substitution, an object-literal property name, or a file-local `const`
 * bound to one of those. A subject the analysis cannot resolve is a **finding**,
 * never a skip (FR-016, issue #113).
 *
 * That rule matters more here than anywhere else in the estate, and the reason
 * is measurable: the overlay population in this repository is two modules and
 * one decoration. A walk that silently skipped what it could not read would
 * print `entries=1` over a deployment with fifty, and nothing else in the tree
 * would notice.
 *
 * ## What it cannot see, stated here rather than discovered later
 *
 *  - a seam call inside a helper the overlay module imports from **outside**
 *    its own directory. The population is the deployment's own overlay tree
 *    (§3.1), so a `ctx` handed to a function in `admin/` or in a core module is
 *    not read. It is also not a shape a deployment can reach: an overlay module
 *    may not name a file in another module's directory
 *    (`check:module-boundary`), and a helper of the deployment's own lives
 *    inside the overlay module;
 *  - a `ModuleContext` reached through a value the analysis cannot type — the
 *    receiver must be an identifier the file declares with the annotation
 *    `ModuleContext`, which is how every `registerModule` in the tree is
 *    written. A receiver it cannot place contributes no site, and refusal 3
 *    ("no seam call of any kind read") is what stops that from becoming a clean
 *    report over a tree full of them;
 *  - a queue name a worker takes from a value built at run time. `ctx.worker`
 *    takes a **constructed** `Worker`, so the name is read from the
 *    `new Worker('<literal>', …)` the call wraps, directly or through a
 *    file-local binding. Anything else is `computed-subject`.
 */
import { realpathSync } from 'node:fs';

import ts from 'typescript';

import * as publishedContracts from '@endora-commerce/contracts';
import {
  commandActionFiltersOverlap,
  guardSeamReplacementFor,
  isGuardSeamRegistration,
} from '@endora-commerce/contracts';
import type {
  DivergenceBoundary,
  DivergenceDetail,
  DivergenceEntry,
  DivergenceKind,
  DivergenceReport,
  PolicyCombiner,
} from '@endora-commerce/contracts';

import { formOverrideDeclarationsIn, presentationOnly } from './admin-forms.js';
import { commandMiddlewareDeclarationsIn, isManifestFile } from './command-middleware-declarations.js';
import { readManifestDependencies, readManifestPortEdges } from './overlay-boundary.js';
import { isLazyPortCall, lazyPortCallees, resolutionsIn } from './port-registrations.js';
import { policyContributionDeclarationsIn } from './policy-declarations.js';

// ---------------------------------------------------------------------------
// 1. The seam classification — every `ModuleContext` member has exactly one home
// ---------------------------------------------------------------------------

/**
 * What one `ModuleContext` member is, from the ladder's point of view.
 *
 *  - `divergence` — the member produces a report entry of `kind`, on `rung`.
 *  - `own-surface` — the member exists and is a module acting on its **own**
 *    surface, so it is not a divergence from core. `why` is what
 *    {@link DivergenceBoundary.notRecorded} renders.
 *  - `not-a-seam` — a builder or an accessor. `asClass` constructs a
 *    registration; it does not register one.
 */
export type SeamClassification =
  | { readonly verdict: 'divergence'; readonly kind: DivergenceKind; readonly rung: number | null }
  | { readonly verdict: 'own-surface'; readonly why: string }
  | { readonly verdict: 'not-a-seam'; readonly why: string };

/**
 * The rung table, keyed by `ModuleContext`'s own member spelling.
 *
 * **The population is not this map** — it is the members the platform's source
 * declares, read by {@link moduleContextSeams}. A member this map does not name
 * is the `unclassified-seam` finding, which is what stops the eleventh seam
 * arriving unclassified the way `rootPlugin` did.
 *
 * The three `rung: null` entries are the ladder's own table's three `—` rows
 * (`escalation-ladder.md` §2, `data-model.md` §2.3): a registration and a worker
 * are a module contributing its own surface to the container and to the queue,
 * and the ladder ranks ways of changing what **core** does. They are recorded
 * because a deployment adding either is a way its tree differs from core; they
 * carry no rung because there is no cost to core in them.
 */
export const SEAM_CLASSIFICATION: Readonly<Record<string, SeamClassification>> = {
  'di.register': { verdict: 'divergence', kind: 'registration', rung: null },
  'di.providePort': { verdict: 'divergence', kind: 'port-provided', rung: 3 },
  'di.decorate': { verdict: 'divergence', kind: 'decoration', rung: 4 },
  subscribe: { verdict: 'divergence', kind: 'subscription', rung: 1 },
  interceptors: { verdict: 'divergence', kind: 'interceptor', rung: 2 },
  // `specs/176-command-hooks-outbox/` P2 — rung 2's second mechanism: an
  // interceptor runs around an endpoint the owner serves, a command hook runs
  // inside a write the owner declared hookable. Both are a published identity
  // the owner versions, and both may veto.
  commandHooks: { verdict: 'divergence', kind: 'command-hook', rung: 2 },
  // `specs/189-command-middleware/` FR-034 — rung 2 beside hooks: code on the
  // Command Bus for every matching Command, `admit` before it runs and
  // `observe` after it settled. The entries are derived from the overlay's
  // manifest declaration, which carries the filter; the `ctx.commandMiddleware`
  // call that registers the code is not a second site.
  commandMiddleware: { verdict: 'divergence', kind: 'command-middleware', rung: 2 },
  // `specs/188-policy-points/` FR-016, research R-13 — rung 3: the owner
  // published a decision as a policy point and the deployment takes part in it,
  // which is what rung 3's "ask the owner for a port" produces for a strategy.
  // The entries are derived from the overlay's `policyContributions`; the
  // `ctx.policyParticipants` call that registers the code is not a second site.
  policyParticipants: { verdict: 'divergence', kind: 'policy-participant', rung: 3 },
  policyPoint: { verdict: 'not-a-seam', why: 'a module declaring its own decision point' },
  rootPlugin: { verdict: 'divergence', kind: 'root-plugin', rung: 4 },
  worker: { verdict: 'divergence', kind: 'worker', rung: null },

  routes: {
    verdict: 'own-surface',
    why: 'a route an overlay module registers is its own route, gated on its own module — not a change to what core serves',
  },
  ungatedRoutes: {
    verdict: 'own-surface',
    why: "the module's own route, outside the module's own gate; the reason string is required at the call and is read there, and it removes no other module's gate",
  },
  // `specs/187-side-table-extensions/` B1 — data ladder D1, not a code rung: the
  // loader reads the module's own declared side table, and a host read port
  // attaches it only when its caller names this module in `include`.
  entityExtensionLoaders: {
    verdict: 'own-surface',
    why: "the module's own side table, read only for a caller that names this module in `include`; without it the host's read answers exactly as core does",
  },
  // `specs/193-admin-form-extensions/` T025 — both are a module acting on its
  // own surface: `fieldSets` lists the writers of a field set the module's own
  // manifest declares (another module's is refused at composition), and
  // `fieldFormats` validates formats in the module's own namespace. What a
  // deployment changes about a core form is its manifest's `formOverrides`,
  // which the report records as `form-override` from the declaration.
  fieldSets: {
    verdict: 'own-surface',
    why: "the writers of the module's own field set, which only its owner may register; the field-rule check they enable enforces rules other modules declare, and those are recorded where they are declared",
  },
  fieldFormats: {
    verdict: 'own-surface',
    why: "a validator for a format in the module's own namespace, which only a control the module itself declares can require",
  },
  onBoot: {
    verdict: 'own-surface',
    why: "the module's own boot hook, run inside its own system scope; it contributes nothing another module resolves",
  },
  // `specs/192-organization-merge/` — a record-merge host or participant is a
  // module moving its **own** records: the registry refuses a participation
  // that declares another module's entity (`foreign-declaration`), and a host
  // is the module that owns the record type.
  'merge.host': {
    verdict: 'own-surface',
    why: "the module's own record type made mergeable; the runner calls it for that record type only",
  },
  'merge.participate': {
    verdict: 'own-surface',
    why: "the module's own records following a merge, declared in its own manifest; a participation naming another module's entity is refused at composition",
  },

  module: { verdict: 'not-a-seam', why: 'the module identity the context was built for' },
  asClass: { verdict: 'not-a-seam', why: 'a registration builder — it constructs a registration, it does not register one' },
  asFunction: { verdict: 'not-a-seam', why: 'a registration builder' },
  asValue: { verdict: 'not-a-seam', why: 'a registration builder' },
  cradle: {
    verdict: 'not-a-seam',
    why: 'the deferred resolution surface; a cross-module read through it is recorded as `port-consumed` from the `lazyPort` call that spells the name',
  },
  log: { verdict: 'not-a-seam', why: "the platform's logger, bound to this module" },
  // `specs/189-command-middleware/` D-296.12 — an accessor: the kernel's grant
  // for an erasure the module itself declares. Another module's is refused at
  // composition, so a deployment cannot change what core does through it.
  erasureGrant: {
    verdict: 'not-a-seam',
    why: "an accessor for the kernel's grant of an erasure the module itself declares; another module's erasure is refused at composition",
  },
  // Issue #3915 — the module's own erasure, run by the platform while the module
  // is off. It reaches another module only through a port the manifest declares.
  erasurePass: {
    verdict: 'own-surface',
    why: "the module's own erasure of anonymised customers' data, which the platform also runs while the module is off; a port its manifest does not declare is refused at composition",
  },
  // `specs/189-command-middleware/` D-296.14 — an accessor, for the reason
  // above: the kernel's grant for a buyer-self-service action the module's own
  // manifest lists. Another module's is refused at composition.
  buyerSelfServiceGrant: {
    verdict: 'not-a-seam',
    why: "an accessor for the kernel's grant of a buyer-self-service action the module's own manifest lists; another module's action is refused at composition",
  },
  // `specs/189-command-middleware/` D-296.15 — two accessors, for the reason
  // above: the kernel's caller grant of a call the module's own manifest lists
  // in `buyerSelfServiceCalls`, and the owner's check of its own action. A call
  // or a check the module may not hold is refused at composition.
  buyerSelfServiceCallGrant: {
    verdict: 'not-a-seam',
    why: "an accessor for the kernel's caller grant of an owner action the module's own manifest lists in buyerSelfServiceCalls; an unlisted call is refused at composition",
  },
  buyerSelfServiceCallCheck: {
    verdict: 'not-a-seam',
    why: "an accessor for the owner's check of the caller grants of one of its own buyer-self-service actions; another module's action is refused at composition",
  },
};

/**
 * The `ModuleContext` members the platform's source declares — the population
 * the table above is held against.
 *
 * Read from source text so a fixture enters at the top of the analysis, and read
 * as the interface's own members rather than as a list: `di`'s three methods are
 * returned dotted (`di.register`), because that is how {@link calleeTailOf}
 * spells a call on them and a check whose two halves spell one thing differently
 * cannot reconcile them.
 */
export function moduleContextSeams(source: string): string[] {
  const sf = ts.createSourceFile('module-context.ts', source, ts.ScriptTarget.Latest, true);
  const members: string[] = [];

  const nameOf = (member: ts.TypeElement): string | null =>
    member.name !== undefined && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
      ? member.name.text
      : null;

  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'ModuleContext') {
      for (const member of node.members) {
        const name = nameOf(member);
        if (name === null) continue;
        // `di` is a property whose type is an inline object literal of three
        // **methods**, and its members are the seams — so it contributes them
        // and never itself.
        //
        // The expansion is keyed on the members being callable, not on the type
        // being a literal: `module` is also an inline object literal, of two
        // `string` properties, and expanding it would report `ctx.module.id` and
        // `ctx.module.version` as seams the ladder does not classify. A property
        // is a fact the context carries; a method is something a module *does*.
        const type = ts.isPropertySignature(member) ? member.type : undefined;
        if (type !== undefined && ts.isTypeLiteralNode(type)) {
          const callable = type.members.filter(
            (inner) => ts.isMethodSignature(inner) && nameOf(inner) !== null,
          );
          if (callable.length > 0) {
            for (const inner of callable) members.push(`${name}.${nameOf(inner) ?? ''}`);
            continue;
          }
        }
        members.push(name);
      }
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return members;
}

// ---------------------------------------------------------------------------
// 2. The walk
// ---------------------------------------------------------------------------

/** One source the walk read, keyed the way the report keys it. */
export interface OverlaySource {
  /** The overlay module that owns the file. */
  readonly moduleId: string;
  /** Repo-relative path, POSIX separators — for a message a reader can act on. */
  readonly file: string;
  readonly text: string;
}

/** Whether `source` is its overlay module's own manifest — at the module's root, not nested. */
function overlayManifestOf(source: OverlaySource): boolean {
  if (!isManifestFile(source.file)) return false;
  const segments = source.file.split('/');
  return segments[segments.length - 2] === source.moduleId;
}

/** One seam call the walk found, resolved or not. */
export interface SeamSite {
  readonly moduleId: string;
  readonly file: string;
  readonly line: number;
  /** The `ModuleContext` member spelling — `di.decorate`, `interceptors`, … */
  readonly seam: string;
  /** The call as written, truncated — so a `computed-subject` names the call. */
  readonly text: string;
  /**
   * The literal subject, or `null` when the analysis could not resolve one.
   * `null` is the `computed-subject` finding and never a skip.
   */
  readonly subject: string | null;
  /** Kind-specific facts, where the kind has any. */
  readonly interceptor?: {
    readonly phase: 'pre' | 'post';
    readonly order: number;
    readonly id: string;
  };
  /** A command hook's phase and id (176); its subject is the hooked action. */
  readonly commandHook?: {
    readonly phase: 'beforeCommit' | 'afterCommit';
    readonly id: string;
    /** A `fieldSlotHook`'s `projects.unprojected`, sorted by action (D-300.80). */
    readonly unprojected?: readonly { readonly action: string; readonly reason: string }[];
  };
  readonly declaredReason?: string;
  /**
   * The `computed-subject` finding's whole text, where the seam has a more
   * useful one than the generic message — what was unreadable and which forms
   * do read (issue #2081).
   */
  readonly unreadable?: string;
}

/** `ctx.di.register` → `di.register`; `ctx.subscribe` → `subscribe`. */
export function calleeTailOf(node: ts.CallExpression): string {
  const expression = node.expression;
  if (!ts.isPropertyAccessExpression(expression)) return '';
  const inner = expression.expression;
  const prefix = ts.isPropertyAccessExpression(inner) ? `${inner.name.text}.` : '';
  return `${prefix}${expression.name.text}`;
}

/** The identifier a seam call is written on, or `null`. */
function receiverOf(node: ts.CallExpression): ts.Identifier | null {
  const expression = node.expression;
  if (!ts.isPropertyAccessExpression(expression)) return null;
  const inner = expression.expression;
  if (ts.isIdentifier(inner)) return inner;
  if (ts.isPropertyAccessExpression(inner) && ts.isIdentifier(inner.expression)) {
    return inner.expression;
  }
  return null;
}

/**
 * The identifiers this file declares as a `ModuleContext`.
 *
 * Two ways in, and the second is not a relaxation of the first:
 *
 *  1. **An annotation** — a parameter or a `const` whose type node is the
 *     identifier `ModuleContext`. That is how every overlay module in this
 *     repository is written and how a test writes one.
 *  2. **The first parameter of an exported `registerModule`**, whatever it is
 *     named and whether or not it is annotated.
 *
 * ## Why the second exists, and why it is a contract rather than a heuristic
 *
 * `walkAnalysableSources` admits `.js`, and a `.js` file cannot carry a type
 * annotation. So a client who writes their overlay module in JavaScript — which
 * the loader accepts, `UNIT_EXTENSIONS` being `['.js', '.ts']`, and which is
 * what a compiled deployment ships — got **a clean report over a tree full of
 * decorations** (`specs/124-instance-customisation-gap/` FR-009). That is
 * precisely the state refusal 3 exists to refuse, and nothing in an instance
 * called it until FR-008.
 *
 * The `[NEEDS CLARIFICATION]` FR-009 carried was between *any single-parameter
 * exported `registerModule`* and *a parameter named `ctx`*, to be settled by
 * measuring the overlay corpus. Measured on 2026-09-13: the corpus is
 * the two `backend.ts` files under `backend/src/apps/{acceptance,example}`, plus
 * this package's own fixtures, and **every one of them writes
 * `registerModule(ctx: ModuleContext)`** — so the measurement does not
 * discriminate, and the answer comes from the loader instead. It is not a
 * naming convention that makes the first parameter a context: it is
 * `overlayModuleEntriesUnder`, which refuses a `backend.js`/`backend.ts` that
 * exports no `registerModule` function and calls the one it finds with a
 * `ModuleContext` and nothing else. The parameter's *name* is the client's
 * choice and nothing enforces it; the parameter's *identity* is the platform's.
 * Reading the name would be the heuristic.
 *
 * The **first** parameter rather than "the only one": the loader passes the
 * context as argument 0, so a second parameter is a thing the platform never
 * fills and says nothing about the first.
 *
 * A receiver reached any other way — a local the context was handed to, a field
 * on a class — is still unplaceable, and refusal 3 (`no-seam-call-read`) is what
 * keeps that from reading as "this deployment uses no seam". FR-008 is the floor
 * under this widening, not an alternative to it.
 */
function contextBindings(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const declaresContext = (type: ts.TypeNode | undefined): boolean =>
    type !== undefined &&
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    type.typeName.text === 'ModuleContext';

  /** `export function registerModule(…)` / `export const registerModule = (…) =>`. */
  const registerModuleParameter = (node: ts.Node): ts.ParameterDeclaration | null => {
    const exported = (modifiers: ts.NodeArray<ts.ModifierLike> | undefined): boolean =>
      modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;

    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === 'registerModule' &&
      exported(node.modifiers)
    ) {
      return node.parameters[0] ?? null;
    }
    if (
      ts.isVariableStatement(node) &&
      exported(node.modifiers)
    ) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'registerModule') {
          continue;
        }
        const initializer = declaration.initializer;
        if (
          initializer !== undefined &&
          (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
        ) {
          return initializer.parameters[0] ?? null;
        }
      }
    }
    return null;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && declaresContext(node.type)) {
      names.add(node.name.text);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      declaresContext(node.type)
    ) {
      names.add(node.name.text);
    }
    const parameter = registerModuleParameter(node);
    if (parameter !== null && ts.isIdentifier(parameter.name)) {
      names.add(parameter.name.text);
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return names;
}

/**
 * The identifiers this file binds to a context's `di` (issue #1994):
 * `const { di } = ctx`, `const { di: k } = ctx`, `const d = ctx.di`, and an
 * alias of any of those (`const e = d`). Each is the same `ModuleContext.di`,
 * so a call written on it is the seam `ctx.di.<member>(…)` is.
 *
 * Only a destructuring or a property read **of a context binding** counts: a
 * `di` taken off anything else is not the platform's. Anything further — a
 * `di` passed to a helper, stored on a field, or reassigned through a `let` —
 * stays unplaceable, as a context handed elsewhere does.
 */
function kernelBindings(sf: ts.SourceFile, contexts: ReadonlySet<string>): Set<string> {
  const names = new Set<string>();
  const declarations: ts.VariableDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) declarations.push(node);
    node.forEachChild(collect);
  };
  sf.forEachChild(collect);

  const isContext = (node: ts.Expression): boolean => ts.isIdentifier(node) && contexts.has(node.text);
  // Repeated to a fixed point, so an alias declared before the binding it
  // copies is still read; each pass adds at least one name or stops.
  let added = true;
  while (added) {
    added = false;
    const add = (name: string): void => {
      if (names.has(name)) return;
      names.add(name);
      added = true;
    };
    for (const declaration of declarations) {
      const initializer = declaration.initializer!;
      if (ts.isObjectBindingPattern(declaration.name) && isContext(initializer)) {
        for (const element of declaration.name.elements) {
          if (element.dotDotDotToken !== undefined || !ts.isIdentifier(element.name)) continue;
          const property = element.propertyName ?? element.name;
          if (ts.isIdentifier(property) && property.text === 'di') add(element.name.text);
        }
        continue;
      }
      if (!ts.isIdentifier(declaration.name)) continue;
      if (
        ts.isPropertyAccessExpression(initializer) &&
        initializer.name.text === 'di' &&
        isContext(initializer.expression)
      ) {
        add(declaration.name.text);
      } else if (ts.isIdentifier(initializer) && names.has(initializer.text)) {
        add(declaration.name.text);
      }
    }
  }
  return names;
}

/** `kernel.decorate(…)` on a `di` binding → `di.decorate`; `null` for any other call. */
function kernelSeamOf(node: ts.CallExpression, kernels: ReadonlySet<string>): string | null {
  const expression = node.expression;
  if (!ts.isPropertyAccessExpression(expression)) return null;
  const receiver = expression.expression;
  if (!ts.isIdentifier(receiver) || !kernels.has(receiver.text)) return null;
  return `di.${expression.name.text}`;
}

/** File-local `const x = '<literal>'` bindings, for a subject written once above. */
function literalBindings(sf: ts.SourceFile): Map<string, string> {
  const bindings = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const literal = plainLiteral(node.initializer);
      if (literal !== null) bindings.set(node.name.text, literal);
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return bindings;
}

/** A string literal or a template with no substitution; nothing else. */
function plainLiteral(node: ts.Node): string | null {
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

/** A literal, or a file-local `const` that is one. Never a computation. */
function resolveSubject(
  node: ts.Node | undefined,
  bindings: ReadonlyMap<string, string>,
): string | null {
  if (node === undefined) return null;
  const literal = plainLiteral(node);
  if (literal !== null) return literal;
  if (ts.isIdentifier(node)) return bindings.get(node.text) ?? null;
  return null;
}

/** A string literal, or a `+` of string literals: a reason written across lines. Never a computation. */
function literalText(node: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left);
    const right = literalText(node.right);
    return left === null || right === null ? null : left + right;
  }
  return plainLiteral(node);
}

/** The `property: value` assignment of `name`, for a finding that names it. */
function assignmentOf(object: ts.ObjectLiteralExpression, name: string): ts.PropertyAssignment | undefined {
  return object.properties.find(
    (property): property is ts.PropertyAssignment =>
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === name,
  );
}

function propertyOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === name
    ) {
      return property.initializer;
    }
  }
  return undefined;
}

/** The queue name a `new Worker('<name>', …)` names, directly or one hop back. */
function queueNameOf(
  argument: ts.Node | undefined,
  bindings: ReadonlyMap<string, string>,
  workers: ReadonlyMap<string, string>,
): string | null {
  if (argument === undefined) return null;
  if (ts.isNewExpression(argument)) {
    return resolveSubject(argument.arguments?.[0], bindings);
  }
  if (ts.isIdentifier(argument)) return workers.get(argument.text) ?? null;
  return null;
}

/** File-local `const w = new Worker('<name>', …)` bindings. */
function workerBindings(sf: ts.SourceFile, bindings: ReadonlyMap<string, string>): Map<string, string> {
  const workers = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isNewExpression(node.initializer)
    ) {
      const name = resolveSubject(node.initializer.arguments?.[0], bindings);
      if (name !== null) workers.set(node.name.text, name);
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return workers;
}

/**
 * Every hookable-action ref `@endora-commerce/contracts` publishes, keyed
 * `<export>.<member>` — how a hook author spells one
 * (`ORGANIZATION_HOOKABLE_ACTIONS.register`). Read off the package's runtime
 * exports rather than written down, so a ref an owner adds is resolvable the
 * day it is published (D-100).
 */
let publishedRefs: ReadonlyMap<string, string> | null = null;
function publishedHookableActions(): ReadonlyMap<string, string> {
  if (publishedRefs !== null) return publishedRefs;
  const refs = new Map<string, string>();
  for (const [exportName, value] of Object.entries(publishedContracts as Record<string, unknown>)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [member, candidate] of Object.entries(value as Record<string, unknown>)) {
      if (candidate === null || typeof candidate !== 'object') continue;
      const ref = candidate as { action?: unknown; objectType?: unknown; phases?: unknown };
      if (typeof ref.action === 'string' && typeof ref.objectType === 'string' && Array.isArray(ref.phases)) {
        refs.set(`${exportName}.${member}`, ref.action);
      }
    }
  }
  publishedRefs = refs;
  return refs;
}

/** Local name → export name, for every binding this file imports from `@endora-commerce/contracts`. */
function contractsImports(sf: ts.SourceFile): Map<string, string> {
  const imports = new Map<string, string>();
  for (const statement of sf.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== '@endora-commerce/contracts'
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      imports.set(element.name.text, (element.propertyName ?? element.name).text);
    }
  }
  return imports;
}

/**
 * The action a command hook's `on:` names, or `null`. Three spellings resolve
 * and nothing else does: a published ref (`ORG.register`, through the file's
 * own import), a `hookableAction('<action>', …)` call, and a literal
 * `{ action: '<action>', … }` — the last is how a package with no runtime
 * dependency on `@endora-commerce/contracts` writes one. A ref bound to a local
 * is a `computed-subject`, never a skip.
 */
function hookedActionOf(
  node: ts.Expression | undefined,
  bindings: ReadonlyMap<string, string>,
  imports: ReadonlyMap<string, string>,
): string | null {
  if (node === undefined) return null;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const exported = imports.get(node.expression.text);
    if (exported === undefined) return null;
    return publishedHookableActions().get(`${exported}.${node.name.text}`) ?? null;
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'hookableAction') {
    return resolveSubject(node.arguments[0], bindings);
  }
  if (ts.isObjectLiteralExpression(node)) {
    return resolveSubject(propertyOf(node, 'action'), bindings);
  }
  return null;
}

/**
 * The local names `fieldSlotHook` goes by in this file — every binding a named
 * import from `@endora-commerce/platform` (or one of its subpaths) gives it,
 * aliases included. A same-named function from anywhere else is not the
 * platform's helper, so it is not read as one.
 */
function fieldSlotHookNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier !== '@endora-commerce/platform' && !specifier.startsWith('@endora-commerce/platform/')) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'fieldSlotHook') {
        names.add(element.name.text);
      }
    }
  }
  return names;
}

/** `fieldSlotHook`'s own id suffix for one of several writers (`kernel/forms/field-slot-hook.ts`). */
function fieldSlotHookSlug(action: string): string {
  return action.replace(/[._]+/gu, '-');
}

const COMMAND_HOOKS_READABLE =
  'The analysis reads a literal array of entries, `ctx.commandHooks([{ id, on, phase, handler }])`, ' +
  'or a `fieldSlotHook({ … })` call imported from `@endora-commerce/platform` whose `id` is a literal ' +
  'and whose `on` is a literal array of hookable-action refs, passed directly or spread into that array; ' +
  'a variable, a spread of an array held elsewhere or any other call is not read';

const CALL_TEXT_LIMIT = 120;

function callText(node: ts.Node, sf: ts.SourceFile): string {
  const text = node.getText(sf).replace(/\s+/g, ' ');
  return text.length > CALL_TEXT_LIMIT ? `${text.slice(0, CALL_TEXT_LIMIT)}…` : text;
}

/**
 * Every seam call in one deployment's overlay tree.
 *
 * The fixture enters here as source text, which is the top of this analysis:
 * every classification below — the receiver, the seam spelling, the literal
 * resolution — runs over it.
 */
export function deriveSeamSites(sources: readonly OverlaySource[]): SeamSite[] {
  const sites: SeamSite[] = [];

  for (const source of sources) {
    const sf = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true);
    const contexts = contextBindings(sf);
    const kernels = kernelBindings(sf, contexts);
    const bindings = literalBindings(sf);
    const workers = workerBindings(sf, bindings);
    const imports = contractsImports(sf);
    const slotHookNames = fieldSlotHookNames(sf);
    const lazyCallees = lazyPortCallees(sf);
    const lineOf = (node: ts.Node): number =>
      sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    const push = (node: ts.Node, seam: string, rest: Omit<SeamSite, 'moduleId' | 'file' | 'line' | 'seam' | 'text'>): void => {
      sites.push({
        moduleId: source.moduleId,
        file: source.file,
        line: lineOf(node),
        seam,
        text: callText(node, sf),
        ...rest,
      });
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        // `lazyPort<T>(ctx, 'name')` — a helper over the cradle rather than a
        // `ModuleContext` member, and the only kind that records a module
        // *reaching* rather than *contributing*.
        if (isLazyPortCall(node, lazyCallees)) {
          push(node, 'lazyPort', { subject: resolveSubject(node.arguments[1], bindings) });
        }

        const receiver = receiverOf(node);
        const kernelSeam = kernelSeamOf(node, kernels);
        if (kernelSeam !== null || (receiver !== null && contexts.has(receiver.text))) {
          const seam = kernelSeam ?? calleeTailOf(node);
          const [first, second] = node.arguments;
          switch (seam) {
            case 'di.register': {
              if (first !== undefined && ts.isObjectLiteralExpression(first)) {
                for (const property of first.properties) {
                  const name =
                    property.name !== undefined &&
                    (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
                      ? property.name.text
                      : null;
                  push(property, seam, { subject: name });
                }
                // An empty object literal is a call that registers nothing; it
                // is still a site, so the run's `sites` count matches the calls
                // it examined.
                if (first.properties.length === 0) push(node, seam, { subject: null });
              } else {
                push(node, seam, { subject: null });
              }
              break;
            }
            case 'di.providePort':
            case 'di.decorate':
            case 'subscribe': {
              push(node, seam, { subject: resolveSubject(first, bindings) });
              break;
            }
            case 'rootPlugin': {
              const reason = resolveSubject(first, bindings);
              push(node, seam, {
                subject: reason,
                ...(reason === null ? {} : { declaredReason: reason }),
              });
              break;
            }
            case 'worker': {
              push(node, seam, { subject: queueNameOf(first, bindings, workers) });
              break;
            }
            case 'interceptors': {
              if (first !== undefined && ts.isArrayLiteralExpression(first)) {
                for (const element of first.elements) {
                  if (!ts.isObjectLiteralExpression(element)) {
                    push(element, seam, { subject: null });
                    continue;
                  }
                  const target = resolveSubject(propertyOf(element, 'target'), bindings);
                  const phaseText = resolveSubject(propertyOf(element, 'phase'), bindings);
                  const idText = resolveSubject(propertyOf(element, 'id'), bindings);
                  const orderNode = propertyOf(element, 'order');
                  const order =
                    orderNode !== undefined && ts.isNumericLiteral(orderNode)
                      ? Number(orderNode.text)
                      : 0;
                  // `phase` and `id` are required by the registration type, so a
                  // missing one is a `tsc` error rather than this check's
                  // business; an unreadable one makes the whole entry a
                  // `computed-subject`, because its key carries the phase.
                  if (target === null || phaseText === null || idText === null) {
                    push(element, seam, { subject: null });
                    continue;
                  }
                  push(element, seam, {
                    subject: target,
                    interceptor: {
                      phase: phaseText === 'post' ? 'post' : 'pre',
                      order,
                      id: idText,
                    },
                  });
                }
                if (first.elements.length === 0) push(node, seam, { subject: null });
              } else {
                push(node, seam, { subject: null });
              }
              break;
            }
            case 'commandHooks': {
              const unreadable = (at: ts.Node, what: string): void => {
                push(at, seam, {
                  subject: null,
                  unreadable: `\`ctx.commandHooks\` is given ${what} the analysis cannot read: ${callText(at, sf)}. ${COMMAND_HOOKS_READABLE}.`,
                });
              };
              const isSlotHookCall = (expression: ts.Expression): expression is ts.CallExpression =>
                ts.isCallExpression(expression) &&
                ts.isIdentifier(expression.expression) &&
                slotHookNames.has(expression.expression.text);
              // `fieldSlotHook(spec)` returns one `beforeCommit` entry per
              // `spec.on` ref, its id `spec.id` with one ref and
              // `<spec.id>-<action slug>` with several — the same entries the
              // literal array spells (issue #2081).
              const readSlotHook = (call: ts.CallExpression): void => {
                const spec = call.arguments[0];
                const literalSpec =
                  spec !== undefined &&
                  ts.isObjectLiteralExpression(spec) &&
                  !spec.properties.some((property) => ts.isSpreadAssignment(property))
                    ? spec
                    : null;
                const on = literalSpec === null ? undefined : propertyOf(literalSpec, 'on');
                const idText = literalSpec === null ? null : resolveSubject(propertyOf(literalSpec, 'id'), bindings);
                if (
                  idText === null ||
                  on === undefined ||
                  !ts.isArrayLiteralExpression(on) ||
                  on.elements.some((ref) => ts.isSpreadElement(ref))
                ) {
                  unreadable(call, 'a `fieldSlotHook` call');
                  return;
                }
                // `projects.unprojected` (D-300.80): the writers of a projected
                // core key the projection does not hold, each with its reason,
                // shown on every entry of the hook. Read as literals only.
                const projectsNode = literalSpec === null ? undefined : assignmentOf(literalSpec, 'projects');
                let unprojected: { readonly action: string; readonly reason: string }[] | undefined;
                if (projectsNode !== undefined) {
                  const projects = projectsNode.initializer;
                  if (!ts.isObjectLiteralExpression(projects) || projects.properties.some((property) => ts.isSpreadAssignment(property))) {
                    unreadable(projectsNode, 'a `fieldSlotHook` `projects`');
                    return;
                  }
                  const listNode = assignmentOf(projects, 'unprojected');
                  if (listNode !== undefined) {
                    const list = listNode.initializer;
                    const read = ts.isArrayLiteralExpression(list)
                      ? list.elements.map((element) => {
                          if (!ts.isObjectLiteralExpression(element)) return null;
                          const action = resolveSubject(propertyOf(element, 'action'), bindings);
                          const reasonNode = propertyOf(element, 'reason');
                          const reason = reasonNode === undefined ? null : literalText(reasonNode);
                          return action === null || reason === null ? null : { action, reason };
                        })
                      : [null];
                    if (read.some((writer) => writer === null)) {
                      unreadable(listNode, 'a `fieldSlotHook` `projects.unprojected`');
                      return;
                    }
                    const writers = read as { readonly action: string; readonly reason: string }[];
                    if (writers.length > 0) unprojected = [...writers].sort((a, b) => (a.action < b.action ? -1 : a.action > b.action ? 1 : 0));
                  }
                }
                for (const ref of on.elements) {
                  const action = hookedActionOf(ref, bindings, imports);
                  if (action === null) {
                    push(ref, seam, { subject: null });
                    continue;
                  }
                  push(ref, seam, {
                    subject: action,
                    commandHook: {
                      phase: 'beforeCommit',
                      id: on.elements.length === 1 ? idText : `${idText}-${fieldSlotHookSlug(action)}`,
                      ...(unprojected === undefined ? {} : { unprojected }),
                    },
                  });
                }
                if (on.elements.length === 0) push(call, seam, { subject: null });
              };
              if (first !== undefined && isSlotHookCall(first)) {
                readSlotHook(first);
              } else if (first !== undefined && ts.isArrayLiteralExpression(first)) {
                for (const element of first.elements) {
                  if (ts.isSpreadElement(element) && isSlotHookCall(element.expression)) {
                    readSlotHook(element.expression);
                    continue;
                  }
                  if (!ts.isObjectLiteralExpression(element)) {
                    unreadable(element, 'an entry');
                    continue;
                  }
                  const action = hookedActionOf(propertyOf(element, 'on'), bindings, imports);
                  const phaseText = resolveSubject(propertyOf(element, 'phase'), bindings);
                  const idText = resolveSubject(propertyOf(element, 'id'), bindings);
                  // The key carries the id, so an unreadable one is a
                  // `computed-subject` exactly as an unreadable action is.
                  if (action === null || phaseText === null || idText === null) {
                    push(element, seam, { subject: null });
                    continue;
                  }
                  push(element, seam, {
                    subject: action,
                    commandHook: {
                      phase: phaseText === 'afterCommit' ? 'afterCommit' : 'beforeCommit',
                      id: idText,
                    },
                  });
                }
                if (first.elements.length === 0) push(node, seam, { subject: null });
              } else {
                unreadable(node, 'an argument');
              }
              break;
            }
            default: {
              // `routes`, `ungatedRoutes`, `onBoot`, the builders and `cradle`
              // are classified `own-surface` / `not-a-seam` above; they are
              // deliberately not sites, because a site is a divergence
              // candidate and those are not.
              if (second !== undefined) break;
              break;
            }
          }
        }
      }
      node.forEachChild(visit);
    };
    sf.forEachChild(visit);
  }

  return sites;
}

/** One source the route sweep reads, with the module it belongs to. */
export interface RouteSource {
  readonly file: string;
  readonly text: string;
  /** The module that registers what this file registers, or `null`. */
  readonly moduleId: string | null;
}

/**
 * "Has this population already got this file?" — the guard that keeps a file two
 * roots both reach from entering the population twice.
 *
 * The environment this check builds is a **union** of several walks, and two of
 * them legitimately overlap: a module walk root can sit *inside* the platform's
 * source root, in which case that module's files are reached once as the
 * module's and once as the platform's. `files` is then the size of a multiset
 * rather than of a population, and it is the one instrument this estate has for
 * spotting a walk that has gone blind — a number wrong for a reason nobody knows
 * is worse than a number that is missing.
 *
 * Three properties, each of them the design and not a detail.
 *
 *  - **By real path, never by the spelling.** Two roots reaching one file reach
 *    it under two path strings whenever either root is a symlink, and a string
 *    comparison would let both through — which is the case a `git worktree` and
 *    a linked `node_modules` both produce.
 *  - **First claim wins**, so the *narrower* walk's attribution survives: the
 *    passes run most-specific first, and a file inside a module is that module's
 *    however wide a root also covers it. `routeIdentities` already resolves the
 *    same contest the same way for a route it sees twice.
 *  - **It is not keyed on any package, root or name.** The next pair of roots
 *    that overlaps for some other reason is handled by this same guard, because
 *    what it knows about is a file it has already been given.
 *
 * A path `realPathOf` cannot resolve — a file deleted between the walk and the
 * read — falls back to the spelling rather than throwing: this guard's job is to
 * collapse a duplicate, and refusing a run is the caller's decision to take.
 */
export function claimFileOnce(
  realPathOf: (file: string) => string = (file) => realpathSync.native(file),
): (file: string) => boolean {
  const claimed = new Set<string>();
  return (file: string): boolean => {
    // The fallback lives here rather than inside the default resolver so that it
    // holds for an injected one too: the guarantee is the guard's, and a resolver
    // that throws must not take out a walk that has already read the file.
    let key: string;
    try {
      key = realPathOf(file);
    } catch {
      key = file;
    }
    if (claimed.has(key)) return false;
    claimed.add(key);
    return true;
  };
}

/**
 * Every `"<METHOD> <path>"` a route registration in the composition serves, and
 * the module that owns it.
 *
 * `ctx.interceptors`' target is that identity, and the registry accepts one no
 * route matches **silently** — the interceptor simply never runs. So the report
 * reconciles the two, which is the `unmatched-interceptor-target` finding, and
 * the same sweep answers the entry's `owner`: an intercepted endpoint's owner is
 * the module that registered the route, not the module that registered a
 * container name of the same spelling.
 *
 * Deliberately not `check:action-route-permissions`' `findAdminRoutes`: that one
 * filters to `/api/v1/admin/**`, and an interceptor may target any endpoint any
 * module owns.
 */
export function routeIdentities(sources: Iterable<RouteSource>): Map<string, string | null> {
  const identities = new Map<string, string | null>();
  const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all']);

  const claim = (identity: string, moduleId: string | null): void => {
    // First registration wins, and a named owner beats an unnamed one: a route
    // registered inside a module is that module's, whatever a later file in the
    // application's own tree spells.
    const known = identities.get(identity);
    if (known === undefined || (known === null && moduleId !== null)) {
      identities.set(identity, moduleId);
    }
  };

  for (const source of sources) {
    if (!source.text.includes('/api/')) continue;
    const sf = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true);
    const bindings = literalBindings(sf);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        methods.has(node.expression.name.text)
      ) {
        const path = resolveSubject(node.arguments[0], bindings);
        if (path !== null && path.startsWith('/')) {
          const method = node.expression.name.text.toUpperCase();
          const verbs =
            method === 'ALL'
              ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
              : [method];
          for (const verb of verbs) claim(`${verb} ${path}`, source.moduleId);
        }
      }
      node.forEachChild(visit);
    };
    sf.forEachChild(visit);
  }
  return identities;
}

/**
 * One `defineColumnExtension(…)` call an overlay source spells
 * (`specs/190-overlay-full-modules/` FR-047, `contracts/overlay-lifecycle.md` §3).
 *
 * Not a `ModuleContext` seam: a module **exports** its column declarations
 * (`schemaExtensions`), and the platform reads them at discovery. So this is a
 * walk of its own, over the same sources, keyed on the one function a
 * declaration can be made with — the brand `defineColumnExtension` stamps is
 * what the platform refuses a look-alike object without.
 */
export interface ColumnExtensionSite {
  readonly moduleId: string;
  readonly file: string;
  readonly line: number;
  /** The call's source text, for a finding a reader can act on. */
  readonly text: string;
  /** The host table, or `null` when it is not written as a literal. */
  readonly host: string | null;
  /**
   * The physical `x_<module>_*` columns the call declares, sorted — or `null`
   * when they are not written as literal keys of an object literal (a spread,
   * a computed key, a `columns` value held in a variable). A partial list would
   * be a guess, so it is `computed-subject` like an unreadable host (#1941).
   */
  readonly columns: readonly string[] | null;
}

/** `erpCode` → `erp_code` — the platform's `snakeCase` (`kernel/schema-extensions/naming.ts`). */
function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return null;
}

function stringLiteralOf(node: ts.Expression): string | null {
  let current = node;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current) ? current.text : null;
}

/**
 * Every `defineColumnExtension(…)` call in the deployment's overlay sources.
 *
 * The host is read only when it is written as a literal — a value the analysis
 * cannot read is `computed-subject`, never a guess, as every other subject is.
 * Column names are the physical ones (`x_<moduleId>_<snake_case(key)>`), with
 * the module the **file** belongs to: the platform refuses a declaration whose
 * `module` is not its declaring module (V10), so the two agree on any tree that
 * boots.
 */
export function deriveColumnExtensionSites(sources: readonly OverlaySource[]): ColumnExtensionSite[] {
  const sites: ColumnExtensionSite[] = [];
  for (const source of sources) {
    if (!source.text.includes('defineColumnExtension')) continue;
    const sf = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true);
    // The local names the function goes by in this file: its own name, and every
    // alias an import binds it to (`import { defineColumnExtension as col }`), so
    // a rename is still a declaration rather than a call the walk does not see.
    const callees = new Set(['defineColumnExtension']);
    for (const statement of sf.statements) {
      const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        if ((element.propertyName ?? element.name).text === 'defineColumnExtension') {
          callees.add(element.name.text);
        }
      }
    }
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        (ts.isIdentifier(node.expression)
          ? callees.has(node.expression.text)
          : ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === 'defineColumnExtension')
      ) {
        const argument = node.arguments[0];
        let host: string | null = null;
        let columns: string[] | null = null;
        if (argument !== undefined && ts.isObjectLiteralExpression(argument)) {
          // A spread beside the named properties may carry `columns` (or more of
          // them), so nothing read off the literal is the whole declaration.
          const spread = argument.properties.some((property) => ts.isSpreadAssignment(property));
          for (const property of argument.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const name = propertyNameText(property.name);
            if (name === 'host') host = stringLiteralOf(property.initializer);
            if (name === 'columns' && !spread) columns = literalColumnKeys(property.initializer);
          }
        }
        sites.push({
          moduleId: source.moduleId,
          file: source.file,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          text: node.getText(sf).replace(/\s+/g, ' ').slice(0, 160),
          host,
          columns: columns?.map((key) => `x_${source.moduleId}_${snakeCase(key)}`).sort() ?? null,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return sites;
}

/** The literal keys of a `columns` object literal, or `null` when any is not one. */
function literalColumnKeys(initializer: ts.Expression): string[] | null {
  let current = initializer;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  if (!ts.isObjectLiteralExpression(current)) return null;
  const keys: string[] = [];
  for (const column of current.properties) {
    const key = column.name === undefined ? null : propertyNameText(column.name);
    if (key === null) return null;
    keys.push(key);
  }
  return keys;
}

/**
 * Extensible host table → the module that owns it, from the one registry the
 * platform derives its own list from (`CUSTOM_FIELD_HOST_BINDINGS`). The CLI
 * reads an instance without loading the platform, and the contracts package is
 * what both share.
 */
export function extensibleHostOwners(): ReadonlyMap<string, string> {
  // Read through the namespace rather than as a named import so a contracts
  // build without the registry reaches this refusal instead of a link error
  // that names no remedy. An empty map here would turn every declaration into
  // `unowned-subject` — blaming the deployment for the toolchain (#1941).
  const bindings = (publishedContracts as { CUSTOM_FIELD_HOST_BINDINGS?: unknown }).CUSTOM_FIELD_HOST_BINDINGS;
  const entries =
    typeof bindings === 'object' && bindings !== null
      ? (Object.values(bindings) as { table?: unknown; ownerModuleId?: unknown }[])
      : [];
  if (
    entries.length === 0 ||
    entries.some((binding) => typeof binding.table !== 'string' || typeof binding.ownerModuleId !== 'string')
  ) {
    throw new Error(
      '[divergence] @endora-commerce/contracts exports no usable CUSTOM_FIELD_HOST_BINDINGS, so no ' +
        'extensible host table has an owner and every column extension would read as unowned. ' +
        'The CLI and the contracts package it resolved disagree: reinstall so both come from one release.',
    );
  }
  return new Map(entries.map((binding) => [binding.table as string, binding.ownerModuleId as string]));
}

// ---------------------------------------------------------------------------
// 3. The findings
// ---------------------------------------------------------------------------

export type DivergenceFindingKind =
  /** A subject the analysis cannot resolve to a literal (FR-016). */
  | 'computed-subject'
  /** A decorated or consumed name no module in the composition registers. */
  | 'unowned-subject'
  /** An interceptor target no route registration matches. */
  | 'unmatched-interceptor-target'
  /** A derived entry with no reason in the deployment's declaration. */
  | 'undeclared-divergence'
  /** A reason keyed to no derived entry. */
  | 'stale-reason'
  /** A `ModuleContext` member no rung classifies (FR-031). */
  | 'unclassified-seam'
  /** An order entry naming a registration no two overlay modules decorate. */
  | 'stale-decoration-order'
  /** An order entry naming a module that is not one of this deployment's. */
  | 'foreign-order-member'
  /** An order entry naming fewer modules than decorate that name. */
  | 'incomplete-order'
  /** A `commandMiddlewareOrder` entry naming no `admit` contributor of this deployment (189). */
  | 'stale-middleware-order'
  /** A `commandMiddlewareOrder` naming one module of a tie and not the other (189). */
  | 'incomplete-middleware-order'
  /** An overlay's decoration of one of the four guard seams (189 FR-051; D-296). */
  | 'deprecated-decoration'
  /** A policy contribution or grant naming a point no manifest in the tree declares (188 FR-004, FR-016). */
  | 'unowned-policy-point'
  /** A policy grant naming a module the tree composes as core or as an overlay module (188 FR-024). */
  | 'policy-grant-not-a-package'
  /** A `lazyPort` name a sibling overlay provides, with no declared edge to it (issue #1952). */
  | 'undeclared-port-dependency';

export interface DivergenceFinding {
  readonly kind: DivergenceFindingKind;
  readonly deployment: string;
  /** Repo-relative, or the declaration's own path; never a line-keyed identity. */
  readonly where: string;
  readonly detail: string;
  /**
   * Absent means `'error'`, so every finding written before 189 keeps failing. `'warning'` is
   * printed and does not fail a run. `deprecated-decoration` was the one warning, in 0.113.0;
   * since 0.114.0 it is an `'error'` and no kind raises a warning
   * (`specs/189-command-middleware/contracts/guard-seam-narrowing.md` §3, §4).
   */
  readonly severity?: 'error' | 'warning';
}

/** A finding fails the run unless it says it is a warning. */
export function isDivergenceError(finding: Pick<DivergenceFinding, 'severity'>): boolean {
  return finding.severity !== 'warning';
}

/** The two counts a summary line prints: `findings=<errors> warnings=<warnings>`. */
export function divergenceFindingCounts(
  findings: ReadonlyArray<Pick<DivergenceFinding, 'severity'>>,
): { readonly errors: number; readonly warnings: number } {
  const errors = findings.filter(isDivergenceError).length;
  return { errors, warnings: findings.length - errors };
}

/** `check:divergence`'s exit over its findings: 1 when any is an error, 0 over warnings alone. */
export function divergenceExitCode(findings: ReadonlyArray<Pick<DivergenceFinding, 'severity'>>): 0 | 1 {
  return findings.some(isDivergenceError) ? 1 : 0;
}

/** What each finding means and what to do about it. */
export const DIVERGENCE_REMEDIES: Readonly<Record<DivergenceFindingKind, string>> = {
  'computed-subject':
    'A seam subject — a decoration name, an interceptor target, an event, a port, a queue or a\n' +
    'registration key — is not a literal, so the report cannot say what this deployment changed.\n' +
    'Reading it as "no divergence" is the direction that agrees with the defect (issue #113), so it\n' +
    'is a finding. Write the subject as a string literal, or as a `const` in the same file.',
  'unowned-subject':
    'The name this deployment decorates or consumes is registered by no module in the composition.\n' +
    'Composition throws for it at boot; this is the same refusal in a better place — the merge\n' +
    'request that wrote it. Check the spelling against the owner module’s `ctx.di.register` /\n' +
    '`ctx.di.providePort` call, or the port’s doc block, which names its container name.',
  'unmatched-interceptor-target':
    'An interceptor names an endpoint identity no route registration matches. The registry accepts\n' +
    'it silently — the interceptor simply never runs — so nothing else in the platform would tell\n' +
    'you. The identity is `"<METHOD> <route pattern>"`, the pattern exactly as the owner registers\n' +
    'it (`/api/v1/orders/:id`, not `/api/v1/orders/123`).',
  'undeclared-divergence':
    'This deployment diverges from core here and its declaration says nothing about it. Add the\n' +
    'entry’s key to `reasons` in `backend/src/apps/<deployment>/divergence.ts`, with a sentence\n' +
    'naming what core does and what this deployment does instead — "we do not need it" is not a\n' +
    'reason (D-101).',
  'stale-reason':
    'A reason describes a divergence the tree no longer holds. That is how a deployment silently\n' +
    'reacquires a hazard it once declared (D-101’s own reasoning, applied to a wider subject).\n' +
    'Delete the key, or restore the divergence it describes.',
  'unclassified-seam':
    '`ModuleContext` declares a member the escalation ladder does not classify. Every seam has\n' +
    'exactly one rung, one `own-surface` reason or one `not-a-seam` reason\n' +
    '(`contracts/escalation-ladder.md` §3.1), and a member with none would be a way to diverge that\n' +
    'the report cannot see. Classify it in `SEAM_CLASSIFICATION` and give the ladder its rung.',
  'stale-decoration-order':
    'A `decorationOrder` entry names a registration that no two of this deployment’s overlay\n' +
    'modules decorate. It changes nothing today and will describe the wrong thing the next time a\n' +
    'decoration is added — which is how a deployment silently reacquires an ambiguity it resolved.',
  'foreign-order-member':
    'A `decorationOrder` entry names a module that is not one of this deployment’s overlay modules.\n' +
    'Only an overlay module may decorate a name it does not own (D-156.4, narrowed by D-296 for\n' +
    'the four guard seams only), so there is no ordering this entry can resolve — the composer would\n' +
    'ignore it.',
  'incomplete-order':
    'A `decorationOrder` entry names fewer modules than decorate that registration. A partial order\n' +
    'refuses the composition at boot (`AmbiguousDecorationError`) rather than ordering it, so the\n' +
    'entry reads as a decision and behaves as a comment.',
  'stale-middleware-order':
    'A `commandMiddlewareOrder` entry names a module that contributes no `admit` command middleware\n' +
    'to this deployment. The composer refuses it at boot (`StaleCommandMiddlewareOrderError`): an\n' +
    'order for a module that is not there orders nothing, and will order the wrong thing later.\n' +
    'Remove the entry from `divergence.ts`.',
  'incomplete-middleware-order':
    'A `commandMiddlewareOrder` names one module of a tie and not the other: two `admit` command\n' +
    'middlewares whose filters can match one Command, from modules neither of which depends on the\n' +
    'other. The composer refuses the pair at boot (`UnorderedCommandMiddlewareError`) unless both\n' +
    'are named — add the missing module where it should run (first runs first).',
  'deprecated-decoration':
    'An overlay module decorates one of the four guard seams a composition root supplies —\n' +
    '`commandBus`, `auditLogService`, `eventBus` or `emFactory` — through which Principles XI and\n' +
    'XIII are enforced. D-296 narrows D-156.4 for these four names only: the decoration was\n' +
    'deprecated in 0.113.0, and since 0.114.0 composition refuses it with\n' +
    '`GuardSeamDecorationError`.\n' +
    'Replace it with the declared seam the finding names (command middleware, a command hook,\n' +
    '`ctx.subscribe`); see `docs/docs/architecture/customisation-ladder.md`. Decorating any other\n' +
    'root-supplied name, or a module’s registration, is unchanged.',
  'unowned-policy-point':
    'A policy contribution of an overlay module, or a `policyParticipantGrants` entry, names a\n' +
    'policy point no manifest in the tree declares in `policyPoints`. At run time a contribution\n' +
    'to an absent point is dropped without a word and a grant for one refuses the boot\n' +
    '(`InvalidPolicyParticipantGrantError`, unknown-point). Correct the point id against the\n' +
    'owner’s manifest, or drop the entry.',
  'policy-grant-not-a-package':
    'A `policyParticipantGrants` entry names a module this tree composes as a core module or as one\n' +
    'of this deployment’s overlay modules. Neither needs a grant — only an installed third-party\n' +
    'package does (D-295 item 5) — and the boot refuses the entry (`InvalidPolicyParticipantGrantError`,\n' +
    'not-a-package). Remove it.',
  'undeclared-port-dependency':
    'An overlay module resolves — through `lazyPort` or the container cradle — a name a sibling\n' +
    'overlay module of this deployment registers, and its manifest does not declare that sibling:\n' +
    'neither in `dependencies` (directly or through another overlay module) nor with an\n' +
    '`acknowledgedDependencies` or `nonBindingDependencies` entry on that name. Without the edge the\n' +
    'lifecycle never learns about it, so an operator can switch the provider off underneath the\n' +
    'consumer and every call answers 503. Add the sibling to `dependencies` in the consumer’s\n' +
    '`manifest.ts`, written as literals (`specs/190-overlay-full-modules/contracts/overlay-ports.md` §5).',
};

/**
 * What the report does not cover, with a reason each (FR-018).
 *
 * `hostNotRecorded` is how a **host** states its own narrowing, and it is the
 * whole answer to the question T138a had to settle: this repository derives the
 * owner map from module *sources* and from a bridging table its composition
 * roots carry, and a client's instance has neither. The kinds are identical —
 * all nine are derived from the deployment's own overlay tree, which is the one
 * population the two hosts share exactly — but the **attribution** differs, and
 * a report that was silently narrower would be worse than no report at all,
 * because a deployment's divergence is exactly the thing a client is asked to
 * trust. So the sentences go in the artefact, in the field FR-018 already has
 * for making silence readable, rather than into a release note nobody reads
 * beside the report. This repository passes none and its six committed
 * artefacts are byte-identical.
 */
export function divergenceBoundary(
  classification: Readonly<Record<string, SeamClassification>> = SEAM_CLASSIFICATION,
  hostNotRecorded: ReadonlyArray<{ readonly seam: string; readonly why: string }> = [],
): DivergenceBoundary {
  const recorded = [
    ...new Set(
      Object.values(classification)
        .filter((entry): entry is Extract<SeamClassification, { verdict: 'divergence' }> =>
          entry.verdict === 'divergence',
        )
        .map((entry) => entry.kind),
    ),
  ];
  // `port-consumed` is a kind with no `ModuleContext` member — it comes from
  // `lazyPort` over the cradle — and `omission` comes from the declaration and
  // from no seam at all. Both are recorded, so both are named here.
  //
  // `column-extension` is the third with no member: a module exports its column
  // declarations rather than calling a seam (190, FR-047).
  //
  // `form-override` and `form-override-grant` are the fourth and fifth
  // (`specs/193-admin-form-extensions/` FR-070): a manifest declaration and a
  // `divergence.ts` grant respectively, neither a seam call.
  //
  // `policy-participant-grant` is the sixth (`specs/188-policy-points/` FR-016):
  // a `divergence.ts` grant, not a seam call.
  for (const kind of ['port-consumed', 'omission', 'column-extension', 'form-override', 'form-override-grant', 'policy-participant-grant'] as const) {
    if (!recorded.includes(kind)) recorded.push(kind);
  }
  recorded.sort();

  const notRecorded = Object.entries(classification)
    .filter((entry): entry is [string, Extract<SeamClassification, { verdict: 'own-surface' }>] =>
      entry[1].verdict === 'own-surface',
    )
    .map(([seam, entry]) => ({ seam: `ctx.${seam}`, why: entry.why }))
    .sort((a, b) => a.seam.localeCompare(b.seam));

  notRecorded.push({
    seam: 'manifest.ts declarations (permissions, palette actions, i18n bundles, CLI commands)',
    why: 'each is a module declaring its own surface, and each is already swept by the instrument that owns it — the permission inventory, the bundle-shape test, the action-route check',
  });
  // `specs/190-overlay-full-modules/` FR-047. An overlay module's own tables are
  // the schema form of its own routes: recording each would be noise that trains
  // a reader to skip the report (R-16). What it adds to **another** module's
  // table is recorded, as `column-extension`.
  notRecorded.push({
    seam: "an overlay module's own entities and migrations",
    why: 'a table an overlay module creates is its own surface, migrated under the foreign-schema guard with no exemption, so it cannot touch a table it does not own; what it declares on another module\'s table is recorded, as a column extension',
  });

  // `specs/193-admin-form-extensions/` FR-070. A slot field is the module's own
  // value in its own table, written by its own hook; the hook is recorded, as a
  // `command-hook`, and what it changes on another module's form is recorded,
  // as a `form-override`.
  notRecorded.push({
    seam: "an admin layer's slot fields (`AdminContributions.fields`)",
    why: "a slot field is the module's own value, stored in its own side table or its own columns and written by its own hook on the host's write — the hook is recorded, as a command hook, and any change to the host form's own fields is recorded, as a form override",
  });

  // `specs/190-overlay-full-modules/contracts/overlay-ports.md` §5.
  notRecorded.push({
    seam: 'a port an overlay module consumes from a sibling overlay module',
    why: "the port is the deployment's own surface and diverges from nothing in core — its provider's `port-provided` is recorded; the consumer's import is held by the overlay boundary analysis (`check:module-boundary`, `endora generate`) and its edge by the manifest `dependencies`",
  });

  // Appended rather than merged into the sort above: the seam entries are the
  // classification's and are ordered by it, and a host's own narrowing is a
  // different claim — it is about this *run*, not about `ModuleContext`.
  notRecorded.push(...hostNotRecorded);

  return {
    recorded,
    notRecorded,
    runtimeOnly: [
      {
        fact: "an installed extension package's interceptors and subscriptions",
        why: 'a package is discovered at run time and ships compiled output; what it registers is a fact about a process, not about this tree. An installed package cannot decorate at all (D-156.3), which is what keeps the highest-value seam inside this artefact',
      },
      {
        fact: "the operator's activation choices",
        why: 'presence is the conjunction of two orthogonal axes (Principle XVII), and activation is a Setting in the store. Whether a divergence recorded here is live is the running instance’s answer, and a build-time artefact gating on it would be the shape D-67/D-68 refuse',
      },
      {
        fact: "a granted package's policy participants",
        why: 'a package is discovered at run time, so which participants it contributes to a point it is granted is a fact about a process; the grant is recorded here, and the boot refuses a grant that describes nothing (`InvalidPolicyParticipantGrantError`)',
      },
      {
        fact: 'chain position and observed overrides',
        why: 'a chain participant’s position depends on core contributors and on the origin tiers, and whether it reads the previous verdict is observed per evaluation; `detail.position` is `null` here, and the platform screen and `kernel.policies` carry both',
      },
      {
        fact: 'whether each decoration applied, and at what depth',
        why: 'depth is a fact about a composition rather than about a tree: which wrap went innermost is what `decorationOrder` and the composer’s emission order decide together. `detail.depth` is `null` here rather than guessed',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 4. The derivation, as one function
// ---------------------------------------------------------------------------

export interface DivergenceInput {
  /** Deployment name, or `'core'` for the bare-core build. */
  readonly deployment: string;
  /** The overlay root read, repo-relative; `null` for bare core. */
  readonly overlayRoot: string | null;
  /** The overlay module ids this deployment adds, as the directory walk found them. */
  readonly overlayModules: readonly string[];
  /** The deployment's own overlay sources. */
  readonly sources: readonly OverlaySource[];
  /** Every `"<METHOD> <path>"` the composition serves, and who owns it. */
  readonly routes: ReadonlyMap<string, string | null>;
  /** Container name → the module that registers it. A root-supplied name is absent. */
  readonly owners: ReadonlyMap<string, string>;
  /** Names a composition root supplies, which no module owns. */
  readonly rootSupplied: ReadonlySet<string>;
  /**
   * Hookable action → the module that declares it (176). The owner of a
   * `command-hook` entry; absent or missing a key, the entry's owner is `null`
   * — a host that cannot attribute it says so in `hostNotRecorded`.
   */
  readonly actionOwners?: ReadonlyMap<string, string>;
  /**
   * Extensible host table → the module that owns it: the owner of a
   * `column-extension` entry (190, FR-047). Defaults to
   * {@link extensibleHostOwners}; a test passes its own.
   */
  readonly hostOwners?: ReadonlyMap<string, string>;
  /**
   * Field-set id → the module that declares it (193): the owner of a
   * `form-override` or `form-override-grant` entry. Absent, the owner is `null`
   * — a host that cannot attribute field sets says so in `hostNotRecorded`;
   * present and missing the id is `unowned-subject`, as an unknown host table is.
   */
  readonly fieldSetOwners?: ReadonlyMap<string, string>;
  /**
   * Policy point id → its owner and combiner, from every manifest in the tree
   * (`specs/188-policy-points/` FR-016). Absent means none is declared, so every
   * overlay contribution and every grant is `unowned-policy-point`.
   */
  readonly policyPoints?: ReadonlyMap<string, { readonly owner: string; readonly combiner: PolicyCombiner }>;
  /** The core module ids of the tree, so a grant naming one is `policy-grant-not-a-package`. */
  readonly coreModules?: ReadonlySet<string>;
  /** The deployment's declaration. */
  readonly declaration: {
    readonly omittedModules: ReadonlyArray<{ readonly moduleId: string; readonly reason: string }>;
    readonly decorationOrder: Readonly<Record<string, readonly string[]>>;
    readonly reasons: Readonly<Record<string, string>>;
    /** `specs/189-command-middleware/` FR-031 — the `admit` tie-break; absent means none. */
    readonly commandMiddlewareOrder?: readonly string[] | undefined;
    /** `specs/193-admin-form-extensions/` FR-051 — field-set id → grants; absent means none. */
    readonly formOverrideGrants?:
      | Readonly<
          Record<string, ReadonlyArray<{ readonly moduleId: string; readonly packageName: string; readonly reason: string }>>
        >
      | undefined;
    /** `specs/188-policy-points/` FR-023 — point id → package grants; absent means none. */
    readonly policyParticipantGrants?:
      | Readonly<
          Record<string, ReadonlyArray<{ readonly moduleId: string; readonly packageName: string; readonly reason: string }>>
        >
      | undefined;
  };
  /** `ModuleContext`'s own members, from the platform's source. */
  readonly seams: readonly string[];
  readonly classification?: Readonly<Record<string, SeamClassification>>;
  /**
   * What **this host** could not derive, each with a reason — see
   * {@link divergenceBoundary}. Empty for this repository.
   */
  readonly hostNotRecorded?: ReadonlyArray<{ readonly seam: string; readonly why: string }>;
  /**
   * Where the declaration was read, as the reader's own tree spells it — the
   * `where` of every declaration-keyed finding.
   *
   * Omitted means this repository's layout, which is what keeps
   * `check:divergence`'s output unchanged.
   */
  readonly declarationPath?: string;
}

export interface DivergenceResult {
  readonly report: DivergenceReport;
  readonly findings: readonly DivergenceFinding[];
  /** Every seam call examined, resolved or not — the run's `sites`. */
  readonly sites: readonly SeamSite[];
}

/**
 * `<kind>:<module>:<subject>`, with an interceptor's `#<phase>` and a command
 * hook's `#<id>` — one module may register several hooks on one action, and
 * each is a divergence with its own reason.
 */
export function divergenceKeyOf(entry: {
  kind: DivergenceKind;
  module: string;
  subject: string;
  detail: DivergenceDetail;
}): string {
  const suffix =
    entry.detail.kind === 'interceptor'
      ? `#${entry.detail.phase}`
      : entry.detail.kind === 'command-hook'
        ? `#${entry.detail.id}`
        : '';
  return `${entry.kind}:${entry.module}:${entry.subject}${suffix}`;
}

/** `FIELD_OVERRIDE_KINDS`' order, so an entry's kinds read the same in every run. */
const FIELD_OVERRIDE_KIND_ORDER = publishedContracts.FIELD_OVERRIDE_KINDS;

const SEAM_TO_KIND = (
  classification: Readonly<Record<string, SeamClassification>>,
  seam: string,
): DivergenceKind | null => {
  if (seam === 'lazyPort') return 'port-consumed';
  const entry = classification[seam];
  return entry !== undefined && entry.verdict === 'divergence' ? entry.kind : null;
};

const RUNG_OF = (
  classification: Readonly<Record<string, SeamClassification>>,
  seam: string,
): number | null => {
  if (seam === 'lazyPort') return 3;
  const entry = classification[seam];
  return entry !== undefined && entry.verdict === 'divergence' ? entry.rung : null;
};

/**
 * The whole derivation: one report, and every finding it raised producing it.
 *
 * Pure over its input, so a fixture deployment enters at the top of the analysis
 * (issue #130) and the acceptance instrument (SC-008) needs no tree on disk.
 */
export function deriveDivergence(input: DivergenceInput): DivergenceResult {
  const classification = input.classification ?? SEAM_CLASSIFICATION;
  const findings: DivergenceFinding[] = [];
  const overlayModules = [...input.overlayModules].sort();
  const overlaySet = new Set(overlayModules);

  const note = (
    kind: DivergenceFindingKind,
    where: string,
    detail: string,
    severity?: 'error' | 'warning',
  ): void => {
    findings.push({ kind, deployment: input.deployment, where, detail, ...(severity === undefined ? {} : { severity }) });
  };

  // FR-031 — every `ModuleContext` member the platform declares has exactly one
  // classification. A member with none is a way to diverge the report cannot
  // see, which is what let `rootPlugin` arrive unclassified.
  for (const seam of input.seams) {
    if (classification[seam] === undefined) {
      note(
        'unclassified-seam',
        'packages/platform/src/kernel/module-context.ts',
        `\`ctx.${seam}\` is a ModuleContext member the escalation ladder does not classify`,
      );
    }
  }

  const sites = deriveSeamSites(input.sources);
  const entries: DivergenceEntry[] = [];

  // Issue #1952 — an overlay module that resolves a name a **sibling overlay
  // module** registers must declare that sibling: `check:port-dependencies`' rule
  // (the owner is in the transitive `dependencies` closure, or the resolver has
  // an acknowledged or non-binding edge on that name, whichever module it names),
  // over that check's own reading of the resolutions (`port-registrations.ts`'
  // `resolutionsIn`: every `lazyPort` spelling and every cradle read), so the two
  // readers cannot disagree about what a resolution is. The manifests are read as
  // literals, once per module — an instance must not execute a client's manifest
  // to lint it, and a list not written as literals declares nothing
  // (`overlay-boundary.ts`, the same reading). Whatever the consumer imports: the
  // boundary analysis sees an import of the sibling's `ports.ts` and nothing else,
  // so a local copy of the interface leaves the resolution as the only trace.
  const overlayManifests = new Map<string, OverlaySource>();
  for (const source of input.sources) {
    if (overlayManifestOf(source)) overlayManifests.set(source.moduleId, source);
  }
  const dependenciesRead = new Map<string, readonly string[]>();
  const declaredDependencies = (moduleId: string): readonly string[] => {
    let read = dependenciesRead.get(moduleId);
    if (read === undefined) {
      const manifest = overlayManifests.get(moduleId);
      read = manifest === undefined ? [] : (readManifestDependencies(manifest.text, manifest.file) ?? []);
      dependenciesRead.set(moduleId, read);
    }
    return read;
  };
  const edgeNamesRead = new Map<string, ReadonlySet<string>>();
  const declaredEdgeNames = (moduleId: string): ReadonlySet<string> => {
    let read = edgeNamesRead.get(moduleId);
    if (read === undefined) {
      const manifest = overlayManifests.get(moduleId);
      read = new Set(
        manifest === undefined
          ? []
          : readManifestPortEdges(manifest.text, manifest.file).map((edge) => edge.name),
      );
      edgeNamesRead.set(moduleId, read);
    }
    return read;
  };
  const closuresRead = new Map<string, ReadonlySet<string>>();
  const closureOf = (moduleId: string): ReadonlySet<string> => {
    let reachable = closuresRead.get(moduleId);
    if (reachable === undefined) {
      const found = new Set<string>();
      const stack = [...declaredDependencies(moduleId)];
      while (stack.length > 0) {
        const next = stack.pop()!;
        if (found.has(next)) continue;
        found.add(next);
        if (overlaySet.has(next)) stack.push(...declaredDependencies(next));
      }
      reachable = found;
      closuresRead.set(moduleId, reachable);
    }
    return reachable;
  };
  for (const source of input.sources) {
    if (!overlaySet.has(source.moduleId) || isManifestFile(source.file)) continue;
    for (const resolution of resolutionsIn(source.text, source.file, source.moduleId)) {
      const owner = input.owners.get(resolution.name);
      if (owner === undefined || owner === source.moduleId || !overlaySet.has(owner)) continue;
      if (closureOf(source.moduleId).has(owner) || declaredEdgeNames(source.moduleId).has(resolution.name)) {
        continue;
      }
      const how = resolution.via === 'lazyPort' ? '`lazyPort`' : 'the container cradle';
      note(
        'undeclared-port-dependency',
        `${source.file}:${String(resolution.line)}`,
        `overlay module '${source.moduleId}' resolves '${resolution.name}' through ${how}, which ` +
          `its sibling overlay module '${owner}' provides, and its manifest does not declare ` +
          `'${owner}' — add it to \`dependencies\` in '${source.moduleId}'s manifest.ts`,
      );
    }
  }

  const guardSeamsRaised = new Set<string>();
  for (const site of sites) {
    const kind = SEAM_TO_KIND(classification, site.seam);
    // A site whose seam is classified `own-surface` or `not-a-seam` produces no
    // entry by construction — `deriveSeamSites` pushes none for those — so a
    // `null` here is an unclassified member, already reported above.
    if (kind === null) continue;

    if (site.subject === null) {
      note(
        'computed-subject',
        `${site.file}:${site.line}`,
        site.unreadable ?? `\`ctx.${site.seam}\` names a subject the analysis cannot resolve to a literal: ${site.text}`,
      );
      continue;
    }

    const detail = detailFor(kind, site, input.routes);
    if (detail.kind === 'interceptor' && !detail.targetMatched) {
      note(
        'unmatched-interceptor-target',
        `${site.file}:${site.line}`,
        `interceptor '${detail.id}' targets '${site.subject}', which no route registration matches`,
      );
    }

    // Who owns the subject is a per-kind question, because the subjects are not
    // one namespace: a decoration and a port name a **container registration**,
    // an interceptor names an **endpoint**, and a subscription names an
    // **event** — for which the platform publishes no catalogue at all
    // (`escalation-ladder.md` rung 1's stated gap), so its owner is honestly
    // unknown rather than absent.
    let owner: string | null = null;
    if (kind === 'decoration' || kind === 'port-consumed') {
      const registered = input.owners.get(site.subject);
      if (registered === undefined && !input.rootSupplied.has(site.subject)) {
        note(
          'unowned-subject',
          `${site.file}:${site.line}`,
          `'${site.subject}' is registered by no module in the composition`,
        );
        continue;
      }
      owner = registered ?? null;
      // 189 FR-051, FR-052 (D-296, narrowing D-156.4): a root's guard seam,
      // decorated by an overlay. Still an entry, so the report says what the
      // tree holds, and an error beside it: composition refuses the wrap with
      // `GuardSeamDecorationError` since 0.114.0. Any other root-supplied name
      // (`redis`, `orm`, …) raises nothing here.
      //
      // One finding per module and seam (issue #1994): the finding names a file
      // and no line, so a second call on the same seam would repeat it word for
      // word, and composition refuses the module once for that seam.
      const guardSeamKey = `${site.moduleId}\u0000${site.subject}`;
      if (
        kind === 'decoration' &&
        owner === null &&
        isGuardSeamRegistration(site.subject) &&
        !guardSeamsRaised.has(guardSeamKey)
      ) {
        guardSeamsRaised.add(guardSeamKey);
        note(
          'deprecated-decoration',
          site.file,
          `overlay module '${site.moduleId}' decorates the guard seam '${site.subject}', which ` +
            `composition refuses since 0.114.0 (D-296). Instead: ${guardSeamReplacementFor(site.subject)}`,
          'error',
        );
      }
      // `specs/190-overlay-full-modules/contracts/overlay-ports.md` §5 — a port a
      // **sibling overlay module** of this deployment provides is the deployment's
      // own surface: it diverges from nothing in core, so it asks for no reason.
      // What polices it is the overlay boundary analysis and the manifest
      // dependency; `notRecorded` says so. The provider's `port-provided` stays.
      // Its edge is refused above, over every resolution (issue #1952).
      if (
        kind === 'port-consumed' &&
        owner !== null &&
        owner !== site.moduleId &&
        overlaySet.has(owner)
      ) {
        continue;
      }
    } else if (kind === 'interceptor') {
      owner = input.routes.get(site.subject) ?? null;
    } else if (kind === 'subscription') {
      owner = null;
    } else if (kind === 'command-hook') {
      owner = input.actionOwners?.get(site.subject) ?? null;
    } else {
      owner = input.owners.get(site.subject) ?? null;
    }

    const key = divergenceKeyOf({ kind, module: site.moduleId, subject: site.subject, detail });
    entries.push({
      key,
      kind,
      module: site.moduleId,
      subject: site.subject,
      owner,
      rung: RUNG_OF(classification, site.seam),
      detail,
      reason: input.declaration.reasons[key] ?? '',
    });
  }

  // `column-extension` (190, FR-047): what an overlay declares on another
  // module's table. Owned by the host's module; a host no binding names is
  // `unowned-subject`, as a decorated name no module registers is.
  const hostOwners = input.hostOwners ?? extensibleHostOwners();
  for (const site of deriveColumnExtensionSites(input.sources)) {
    if (site.host === null) {
      note(
        'computed-subject',
        `${site.file}:${site.line}`,
        `\`defineColumnExtension\` names a host table the analysis cannot resolve to a literal: ${site.text}`,
      );
      continue;
    }
    if (site.columns === null) {
      note(
        'computed-subject',
        `${site.file}:${site.line}`,
        `\`defineColumnExtension\` declares columns the analysis cannot resolve to literal keys ` +
          `(a spread, a computed key or a value held elsewhere): ${site.text}`,
      );
      continue;
    }
    const owner = hostOwners.get(site.host);
    if (owner === undefined) {
      note(
        'unowned-subject',
        `${site.file}:${site.line}`,
        `'${site.host}' is not an extensible host table, so no module owns the columns declared on it`,
      );
      continue;
    }
    const detail: DivergenceDetail = { kind: 'column-extension', dataRung: 'D2', columns: site.columns };
    const key = divergenceKeyOf({ kind: 'column-extension', module: site.moduleId, subject: site.host, detail });
    entries.push({
      key,
      kind: 'column-extension',
      module: site.moduleId,
      subject: site.host,
      owner,
      rung: null,
      detail,
      reason: input.declaration.reasons[key] ?? '',
    });
  }

  // `command-middleware` (189, FR-034): what an overlay module declares in its
  // manifest — the declaration carries the filter, and is what the composer
  // matches the registration against. The subject is the middleware's id; the
  // owner is `null`, because the subject is the bus, which no module owns.
  const admitContributors = new Map<string, Array<'*' | readonly string[]>>();
  const manifestDependencies = new Map<string, readonly string[]>();
  for (const source of input.sources) {
    if (!isManifestFile(source.file)) continue;
    const reading = commandMiddlewareDeclarationsIn(source.text, source.file);
    if (reading.dependencies !== null) manifestDependencies.set(source.moduleId, reading.dependencies);
    for (const site of reading.unresolved) {
      note(
        'computed-subject',
        `${source.file}:${site.line}`,
        `\`commandMiddleware\` declares a middleware the analysis cannot read as literals: ${site.text}`,
      );
    }
    for (const declaration of reading.declarations) {
      const detail: DivergenceDetail = {
        kind: 'command-middleware',
        phase: declaration.phase,
        id: declaration.id,
        actions: declaration.actions,
      };
      const key = divergenceKeyOf({ kind: 'command-middleware', module: source.moduleId, subject: declaration.id, detail });
      entries.push({
        key,
        kind: 'command-middleware',
        module: source.moduleId,
        subject: declaration.id,
        owner: null,
        rung: RUNG_OF(classification, 'commandMiddleware'),
        detail,
        reason: input.declaration.reasons[key] ?? '',
      });
      if (declaration.phase === 'admit') {
        const filters = admitContributors.get(source.moduleId) ?? [];
        filters.push(declaration.actions);
        admitContributors.set(source.moduleId, filters);
      }
    }
  }

  // `form-override` (193, FR-070): what an overlay module's manifest overrides
  // on another module's field set — one entry per module and target, the kinds
  // merged across its overrides of that target (one may be narrowed to a form,
  // another not). Owned by the field set's owner; rung 2, because the owner's
  // `accepts` is the invitation, as a hookable action is.
  const fieldSetOwnerOf = (fieldSet: string, where: string): string | null | undefined => {
    if (input.fieldSetOwners === undefined) return null;
    const owner = input.fieldSetOwners.get(fieldSet);
    if (owner !== undefined) return owner;
    note(
      'unowned-subject',
      where,
      `'${fieldSet}' is a field set no module in the composition declares, so no module owns the field this override changes`,
    );
    return undefined;
  };
  for (const source of input.sources) {
    if (!isManifestFile(source.file)) continue;
    const reading = formOverrideDeclarationsIn(source.text, source.file);
    for (const site of reading.unresolved) {
      note(
        'computed-subject',
        `${source.file}:${site.line}`,
        `\`formOverrides\` declares an override the analysis cannot read as literals: ${site.text}`,
      );
    }
    const merged = new Map<string, Set<string>>();
    const firstLine = new Map<string, number>();
    for (const declaration of reading.declarations) {
      const kinds = merged.get(declaration.target) ?? new Set<string>();
      for (const kind of declaration.kinds) kinds.add(kind);
      merged.set(declaration.target, kinds);
      if (!firstLine.has(declaration.target)) firstLine.set(declaration.target, declaration.line);
    }
    for (const [target, kinds] of merged) {
      const fieldSet = target.slice(0, target.indexOf('.'));
      const owner = fieldSetOwnerOf(fieldSet, `${source.file}:${String(firstLine.get(target))}`);
      if (owner === undefined) continue;
      const ordered = FIELD_OVERRIDE_KIND_ORDER.filter((kind) => kinds.has(kind));
      const detail: DivergenceDetail = { kind: 'form-override', kinds: ordered, presentationOnly: presentationOnly(ordered) };
      const key = divergenceKeyOf({ kind: 'form-override', module: source.moduleId, subject: target, detail });
      entries.push({
        key,
        kind: 'form-override',
        module: source.moduleId,
        subject: target,
        owner,
        rung: 2,
        detail,
        reason: input.declaration.reasons[key] ?? '',
      });
    }
  }

  // `form-override-grant` (193, FR-051, D-300.2): the deployment lets an
  // installed package override one field set. From the declaration, like an
  // omission, and carrying its own reason the same way — the grant's `reason`
  // is required where it is written.
  const grants = input.declaration.formOverrideGrants ?? {};
  for (const fieldSet of Object.keys(grants).sort()) {
    for (const grant of grants[fieldSet] ?? []) {
      const owner = fieldSetOwnerOf(fieldSet, input.declarationPath ?? `backend/src/apps/${input.deployment}/divergence.ts`);
      if (owner === undefined) continue;
      const detail: DivergenceDetail = { kind: 'form-override-grant', packageName: grant.packageName };
      entries.push({
        key: divergenceKeyOf({ kind: 'form-override-grant', module: grant.moduleId, subject: fieldSet, detail }),
        kind: 'form-override-grant',
        module: grant.moduleId,
        subject: fieldSet,
        owner,
        rung: 2,
        detail,
        reason: grant.reason,
      });
    }
  }

  // `policy-participant` (188, FR-016): what an overlay module's manifest
  // contributes to another module's policy point — one entry per participant.
  // Rung 3. `position` is null here: it depends on core contributors and the
  // origin tiers, which this walk does not see (research R-13).
  const policyPoints = input.policyPoints ?? new Map<string, { owner: string; combiner: PolicyCombiner }>();
  for (const source of input.sources) {
    if (!isManifestFile(source.file)) continue;
    const reading = policyContributionDeclarationsIn(source.text, source.file);
    for (const site of reading.unresolved) {
      note(
        'computed-subject',
        `${source.file}:${site.line}`,
        `\`policyContributions\` declares a participation the analysis cannot read as literals: ${site.text}`,
      );
    }
    for (const declaration of reading.declarations) {
      const point = policyPoints.get(declaration.point);
      if (point === undefined) {
        note(
          'unowned-policy-point',
          `${source.file}:${declaration.line}`,
          `'${source.moduleId}' contributes '${declaration.id}' to policy point '${declaration.point}', which no manifest in the tree declares`,
        );
        continue;
      }
      const detail: DivergenceDetail = {
        kind: 'policy-participant',
        point: declaration.point,
        combiner: point.combiner,
        participantId: declaration.id,
        position: null,
        override: declaration.overrides ? 'declared' : null,
      };
      const subject = `${declaration.point}#${declaration.id}`;
      const key = divergenceKeyOf({ kind: 'policy-participant', module: source.moduleId, subject, detail });
      entries.push({
        key,
        kind: 'policy-participant',
        module: source.moduleId,
        subject,
        owner: point.owner,
        rung: 3,
        detail,
        reason: input.declaration.reasons[key] ?? '',
      });
    }
  }

  // `policy-participant-grant` (188, FR-016, D-295 item 5): the deployment lets
  // an installed package take part in one point. From the declaration, like an
  // omission, with the grant's own inline reason — never `reasons`.
  const policyGrants = input.declaration.policyParticipantGrants ?? {};
  const grantWhere = input.declarationPath ?? `backend/src/apps/${input.deployment}/divergence.ts`;
  for (const pointId of Object.keys(policyGrants).sort()) {
    for (const grant of policyGrants[pointId] ?? []) {
      const point = policyPoints.get(pointId);
      if (point === undefined) {
        note('unowned-policy-point', grantWhere, `the grant to '${grant.moduleId}' names policy point '${pointId}', which no manifest in the tree declares`);
        continue;
      }
      const tree = input.overlayModules.includes(grant.moduleId)
        ? 'an overlay module of this deployment'
        : (input.coreModules?.has(grant.moduleId) ?? false)
          ? 'a core module'
          : null;
      if (tree !== null) {
        note('policy-grant-not-a-package', grantWhere, `the grant for '${pointId}' names '${grant.moduleId}', which is ${tree}, not an installed package`);
        continue;
      }
      const detail: DivergenceDetail = { kind: 'policy-participant-grant', point: pointId, packageName: grant.packageName };
      entries.push({
        key: divergenceKeyOf({ kind: 'policy-participant-grant', module: grant.moduleId, subject: pointId, detail }),
        kind: 'policy-participant-grant',
        module: grant.moduleId,
        subject: pointId,
        owner: point.owner,
        rung: 3,
        detail,
        reason: grant.reason,
      });
    }
  }

  // The omissions, from the declaration and from no seam at all. They are the
  // one kind the declaration supplies the population for, and it is D-101's
  // ruling that it does: the boot refuses an omission that is not declared, so
  // the declaration and the composed set are already two-way against each other
  // in the place that can see the composed set.
  for (const omission of input.declaration.omittedModules) {
    const detail: DivergenceDetail = { kind: 'omission' };
    entries.push({
      key: divergenceKeyOf({
        kind: 'omission',
        module: 'core',
        subject: omission.moduleId,
        detail,
      }),
      kind: 'omission',
      module: 'core',
      subject: omission.moduleId,
      owner: omission.moduleId,
      rung: null,
      detail,
      reason: omission.reason,
    });
  }

  entries.sort((a, b) => a.key.localeCompare(b.key));

  // Where the declaration was read, as the **reader's** tree spells it.
  //
  // A parameter since `specs/110-instance-repository/` T138a, and it had to
  // become one: the default below is this repository's own layout, and a client's
  // instance holds its deployment at `apps/<deployment>/` with no `backend/src`
  // above it. A finding naming a directory the reader does not have is SC-001's
  // second rule broken — *"no repository-relative paths; the reader's tree is not
  // this one"* — and it is the finding's whole job to send someone to a file.
  // Measured on a real scaffolded instance before the parameter existed: every
  // `undeclared-divergence` it raised named `backend/src/apps/instance/divergence.ts`.
  const declarationPath =
    input.declarationPath ??
    (input.deployment === 'core'
      ? '(no deployment)'
      : `backend/src/apps/${input.deployment}/divergence.ts`);

  // FR-004, both directions. An omission and a form-override grant carry their
  // reason inline, so neither is `undeclared-divergence`; every other kind reads
  // the `reasons` map.
  // A policy grant's reason is inline too, and its key is **not** one `reasons`
  // may answer (188 FR-016): a sentence keyed to it is the stale-reason finding.
  const derivedKeys = new Set(entries.filter((entry) => entry.kind !== 'policy-participant-grant').map((entry) => entry.key));
  for (const entry of entries) {
    if (entry.kind === 'omission' || entry.kind === 'form-override-grant' || entry.kind === 'policy-participant-grant') continue;
    if (entry.reason.length === 0) {
      note(
        'undeclared-divergence',
        declarationPath,
        `no reason for \`${entry.key}\` — ${describeEntry(entry)}`,
      );
    }
  }
  for (const key of Object.keys(input.declaration.reasons).sort()) {
    if (!derivedKeys.has(key)) {
      note('stale-reason', declarationPath, `\`${key}\` describes no divergence in this tree`);
    }
  }

  // P3's three build-time findings. The other two — an undeclared ambiguity and
  // a declared order that disagrees with the composition — stay at boot, because
  // an ambiguity is a correctness question and a stale entry is not
  // (`deployment-declaration.md` §3.4).
  const decoratorsOf = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (entry.kind !== 'decoration') continue;
    const modules = decoratorsOf.get(entry.subject) ?? new Set<string>();
    modules.add(entry.module);
    decoratorsOf.set(entry.subject, modules);
  }
  for (const [name, declared] of Object.entries(input.declaration.decorationOrder).sort()) {
    const applied = decoratorsOf.get(name) ?? new Set<string>();
    if (applied.size < 2) {
      note(
        'stale-decoration-order',
        declarationPath,
        `\`decorationOrder['${name}']\` orders ${applied.size} decorating module(s); an order resolves an ambiguity between two or more`,
      );
    }
    for (const member of declared) {
      if (!overlaySet.has(member)) {
        note(
          'foreign-order-member',
          declarationPath,
          `\`decorationOrder['${name}']\` names '${member}', which is not one of this deployment's overlay modules`,
        );
      }
    }
    const missing = [...applied].filter((module) => !declared.includes(module)).sort();
    if (applied.size >= 2 && missing.length > 0) {
      note(
        'incomplete-order',
        declarationPath,
        `\`decorationOrder['${name}']\` omits ${missing.map((id) => `'${id}'`).join(', ')}, which also decorate it`,
      );
    }
  }

  // `commandMiddlewareOrder` (189, FR-031), at build time: the two shapes a
  // reviewer can act on before the composer refuses them at boot.
  const middlewareOrder = input.declaration.commandMiddlewareOrder ?? [];
  for (const member of middlewareOrder) {
    if (!admitContributors.has(member)) {
      note(
        'stale-middleware-order',
        declarationPath,
        `\`commandMiddlewareOrder\` names '${member}', which contributes no admit command middleware to this deployment`,
      );
    }
  }
  if (middlewareOrder.length > 0) {
    const reaches = (from: string, to: string): boolean => {
      const seen = new Set<string>();
      const stack = [...(manifestDependencies.get(from) ?? [])];
      while (stack.length > 0) {
        const next = stack.pop()!;
        if (next === to) return true;
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(...(manifestDependencies.get(next) ?? []));
      }
      return false;
    };
    const ties = (a: string, b: string): boolean =>
      !reaches(a, b) &&
      !reaches(b, a) &&
      admitContributors.get(a)!.some((left) => admitContributors.get(b)!.some((right) => commandActionFiltersOverlap(left, right)));
    const contributors = [...admitContributors.keys()].sort();
    const missing = new Set<string>();
    for (const member of middlewareOrder) {
      if (!admitContributors.has(member)) continue;
      for (const other of contributors) {
        if (other !== member && !middlewareOrder.includes(other) && ties(member, other)) missing.add(other);
      }
    }
    for (const other of [...missing].sort()) {
      note(
        'incomplete-middleware-order',
        declarationPath,
        `\`commandMiddlewareOrder\` omits '${other}', whose admit command middleware ties with a module it names`,
      );
    }
  }

  findings.sort((a, b) =>
    a.kind === b.kind ? a.where.localeCompare(b.where) : a.kind.localeCompare(b.kind),
  );

  return {
    report: {
      deployment: input.deployment,
      generatedFrom: { overlayRoot: input.overlayRoot },
      overlayModules,
      entries,
      boundary: divergenceBoundary(classification, input.hostNotRecorded ?? []),
    },
    findings,
    sites,
  };
}

function detailFor(
  kind: DivergenceKind,
  site: SeamSite,
  routes: ReadonlyMap<string, string | null>,
): DivergenceDetail {
  switch (kind) {
    case 'decoration':
      return { kind: 'decoration', depth: null };
    case 'interceptor': {
      const facts = site.interceptor ?? { phase: 'pre' as const, order: 0, id: '' };
      return {
        kind: 'interceptor',
        phase: facts.phase,
        order: facts.order,
        id: facts.id,
        targetMatched: site.subject !== null && routes.has(site.subject),
      };
    }
    case 'root-plugin':
      return { kind: 'root-plugin', declaredReason: site.declaredReason ?? '' };
    case 'subscription':
      return { kind: 'subscription' };
    case 'port-provided':
      return { kind: 'port-provided' };
    case 'port-consumed':
      return { kind: 'port-consumed' };
    case 'registration':
      return { kind: 'registration' };
    case 'worker':
      return { kind: 'worker' };
    case 'command-hook': {
      const facts = site.commandHook ?? { phase: 'beforeCommit' as const, id: '' };
      return {
        kind: 'command-hook',
        phase: facts.phase,
        id: facts.id,
        ...(facts.unprojected === undefined ? {} : { unprojected: facts.unprojected }),
      };
    }
    case 'omission':
      return { kind: 'omission' };
    case 'column-extension':
      // No `ModuleContext` member is classified to this kind, so no seam site
      // reaches here; its entries are built from `deriveColumnExtensionSites`.
      throw new Error(`a seam site was classified as 'column-extension': ${site.text}`);
    case 'command-middleware':
      // `deriveSeamSites` pushes no site for `ctx.commandMiddleware`; the
      // entries are built from the manifest declaration.
      throw new Error(`a seam site was classified as 'command-middleware': ${site.text}`);
    case 'form-override':
    case 'form-override-grant':
    case 'policy-participant':
    case 'policy-participant-grant':
      // No seam site reaches these: they are built from the manifest's
      // `formOverrides` and `policyContributions`, and from the declaration's grants.
      throw new Error(`a seam site was classified as '${kind}': ${site.text}`);
  }
}

/** One sentence naming the divergence, for a finding a reader can act on. */
export function describeEntry(entry: DivergenceEntry): string {
  const owner = entry.owner === null ? 'a composition root' : `'${entry.owner}'`;
  switch (entry.kind) {
    case 'decoration':
      return `'${entry.module}' wraps '${entry.subject}', which ${owner} registers`;
    case 'interceptor':
      return `'${entry.module}' runs ${entry.detail.kind === 'interceptor' ? entry.detail.phase : ''} on '${entry.subject}'`;
    case 'subscription':
      return `'${entry.module}' subscribes to '${entry.subject}'`;
    case 'port-consumed':
      return `'${entry.module}' resolves the port '${entry.subject}', owned by ${owner}`;
    case 'port-provided':
      return `'${entry.module}' publishes the port '${entry.subject}'`;
    case 'registration':
      return `'${entry.module}' registers '${entry.subject}'`;
    case 'root-plugin':
      return `'${entry.module}' mounts a plugin at the server root`;
    case 'worker':
      return `'${entry.module}' consumes the queue '${entry.subject}'`;
    case 'command-hook':
      return `'${entry.module}' runs ${entry.detail.kind === 'command-hook' ? `'${entry.detail.id}' ${entry.detail.phase}` : ''} inside '${entry.subject}'${entry.owner === null ? '' : `, which ${owner} declares hookable`}`;
    case 'omission':
      return `this deployment does not ship '${entry.subject}'`;
    case 'column-extension':
      return `'${entry.module}' declares columns on '${entry.subject}', which ${owner} owns`;
    case 'command-middleware':
      return `'${entry.module}' runs ${entry.detail.kind === 'command-middleware' ? entry.detail.phase : ''} command middleware '${entry.subject}' on ${entry.detail.kind === 'command-middleware' && entry.detail.actions === '*' ? 'every Command' : 'matching Commands'}`;
    case 'form-override':
      return `'${entry.module}' overrides ${entry.detail.kind === 'form-override' ? entry.detail.kinds.join(', ') : ''} of '${entry.subject}', whose field set ${owner} owns`;
    case 'form-override-grant':
      return `this deployment lets the package '${entry.module}'${entry.detail.kind === 'form-override-grant' ? ` (${entry.detail.packageName})` : ''} override fields of '${entry.subject}', which ${owner} owns`;
    case 'policy-participant':
      return `'${entry.module}' takes part in the ${entry.detail.kind === 'policy-participant' ? `${entry.detail.combiner} ` : ''}policy point '${entry.detail.kind === 'policy-participant' ? entry.detail.point : entry.subject}', which ${owner} owns`;
    case 'policy-participant-grant':
      return `this deployment lets the package '${entry.module}'${entry.detail.kind === 'policy-participant-grant' ? ` (${entry.detail.packageName})` : ''} take part in the policy point '${entry.subject}', which ${owner} owns`;
  }
}

// ---------------------------------------------------------------------------
// 5. The refusals
// ---------------------------------------------------------------------------

/**
 * Why this run may not report on a deployment's divergence at all.
 *
 * `contracts/divergence-report.md` §5 lists seven, and **three of them are not
 * here**, deliberately: refusal 2 (a discovered overlay module the walk opened no
 * source for) is the `overlay-modules` coverage the shared read-size reporter
 * refuses as a short walk, refusal 5 (a registered module contributing no source)
 * is `refuseVacuousModulePopulation`, and refusal 7 (a stale or unpairable
 * emitted manifest) is `refuseStaleEmittedArtefacts`. Each of those is a
 * question the estate already answers in one place, and answering it a second
 * time here is two answers waiting to disagree.
 *
 * The five below are this rule's own, and each names an input whose absence would
 * make a predicate vacuously clean — or, for the fifth, a rendering whose two
 * halves cannot both be true (`specs/124-instance-customisation-gap/` FR-010). The dangerous silence here is **not** an
 * empty walk: with two overlay modules in this repository, almost every partial
 * failure produces a small number that looks exactly like a small tree.
 *
 * Pure, over the record the check hands in — the top of this analysis — so a red
 * proof enters where a real run enters (issue #130).
 */
export type DivergenceRefusalKind =
  /** §5.1 — the population is gone while the artefacts describing it are not. */
  | 'no-deployment-with-committed-artefact'
  /** §5.3 — the load-bearing one: the resolver stopped recognising a call shape. */
  | 'no-seam-call-read'
  /** §5.4 — an owner map that resolved no name; every subject reads as unowned. */
  | 'no-owner-resolved'
  /** §5.6 — the rung table classifies nothing, so §3.4 passes vacuously. */
  | 'no-seam-classified'
  /** §5.8 — one rendering both lists a registration and calls it unowned. */
  | 'self-contradicting-attribution';

export interface DivergenceRefusal {
  readonly kind: DivergenceRefusalKind;
  readonly message: string;
}

export interface DivergenceRefusalInput {
  /** Deployments discovered under `src/apps/`. */
  readonly deployments: readonly string[];
  /** Committed deployment reports on disk, whatever the walk found. */
  readonly committedDeploymentArtefacts: readonly string[];
  /** Seam calls examined across the whole walk, resolved or not. */
  readonly sites: number;
  /** Does the overlay source text spell a seam call at all? */
  readonly overlaySpellsASeamCall: boolean;
  /** Container names the owner map resolved. */
  readonly ownersResolved: number;
  /** `ModuleContext` members the rung table classifies. */
  readonly seamsClassified: number;
  /**
   * Names the rendering both lists as a registration and reports as unowned —
   * {@link selfContradictingSubjects} over the same run's result.
   */
  readonly selfContradictingSubjects?: readonly string[];
}

/**
 * The names one rendering makes two incompatible statements about
 * (`specs/124-instance-customisation-gap/` FR-010).
 *
 * A8 of the instance acceptance criterion printed both in one line:
 *
 * > 1 entries: `registration:instance_acceptance_overlay:instanceAcceptanceOverlayService`;
 * > findings: … [unowned-subject] … `'instanceAcceptanceOverlayService'` is
 * > registered by no module in the composition
 *
 * The rendering knew the overlay module registered the name — it lists the
 * registration — and then reported a decoration of that same name as owned by
 * nobody, over a tree that had booted. Whatever produced that, it is a finding
 * about the **run** and not about the tree, which is what makes it a refusal
 * rather than a tenth finding kind: the remedy `unowned-subject` prints
 * (*"Composition throws for it at boot"*) sends its reader to fix a spelling
 * that is not wrong.
 *
 * Pure over the result, so both hosts get it from the same expression and a red
 * proof enters where a real run enters.
 */
export function selfContradictingSubjects(result: DivergenceResult): string[] {
  const registered = new Set(
    result.report.entries
      .filter((entry) => entry.kind === 'registration')
      .map((entry) => entry.subject),
  );
  const contradicted = new Set<string>();
  for (const finding of result.findings) {
    if (finding.kind !== 'unowned-subject') continue;
    for (const name of registered) {
      // The detail is the finding's own sentence — `'<name>' is registered by
      // no module in the composition` — and the quotes are what stop
      // `blogService` matching a finding about `blogServiceCache`.
      if (finding.detail.includes(`'${name}'`)) contradicted.add(name);
    }
  }
  return [...contradicted].sort();
}

export function divergenceRefusal(input: DivergenceRefusalInput): DivergenceRefusal | null {
  if (input.seamsClassified <= 0) {
    return {
      kind: 'no-seam-classified',
      message:
        'the rung table classifies no seam, so every ModuleContext member would pass ' +
        'unclassified and the ladder would rank nothing; refusing to report a vacuous pass',
    };
  }
  if (input.deployments.length === 0 && input.committedDeploymentArtefacts.length > 0) {
    return {
      kind: 'no-deployment-with-committed-artefact',
      message:
        `no deployment on disk under src/apps/, while ` +
        `${input.committedDeploymentArtefacts.length} committed deployment report(s) name ` +
        'one; the population this run judges is gone, not clean',
    };
  }
  if (input.ownersResolved <= 0) {
    return {
      kind: 'no-owner-resolved',
      message:
        'the port→owner map resolved no container name anywhere in the tree, so every ' +
        'decoration and every consumed port would read as owned by nobody — a finding about ' +
        'the run dressed as one about the tree; refusing to report a vacuous pass',
    };
  }
  const contradictions = input.selfContradictingSubjects ?? [];
  if (contradictions.length > 0) {
    return {
      kind: 'self-contradicting-attribution',
      message:
        `one rendering lists registration(s) of ${contradictions.map((name) => `'${name}'`).join(', ')} ` +
        'and reports the same name(s) as `unowned-subject` — a derivation contradicting itself ' +
        'inside one file, whose remedy text ("Composition throws for it at boot") is untrue of a ' +
        'tree that composed; refusing to report a finding about the run as one about the tree',
    };
  }
  if (input.sites <= 0 && input.overlaySpellsASeamCall) {
    return {
      kind: 'no-seam-call-read',
      message:
        'no seam call of any kind was read across the overlay walk, while the overlay ' +
        'sources spell one — a resolver that stopped recognising `ctx.di.decorate` prints a ' +
        'clean report over a tree full of decorations; refusing to report a vacuous pass',
    };
  }
  return null;
}
