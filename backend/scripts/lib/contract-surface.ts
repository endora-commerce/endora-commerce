/**
 * The contract-surface comparison of `check:release-intent --since` — ruling
 * D-293.3 (OD-4), with the D-293.7 sanctioned-break exception
 * (`specs/186-aggregate-ports/`, US2, T040; contract
 * `specs/186-aggregate-ports/contracts/release-intent-contract-surface.md`; the rule
 * itself is `specs/conventions/contract-surface.md`).
 *
 * **The rule it holds.** A **stable** entry is removed, or changed in a way its
 * direction refuses, only when the base release carried a parseable
 * `@deprecated` on it; a **frozen** entry does not change while it exists; an
 * **additive-only** entry only grows. The base is a release tag, so "carried at
 * the base" is exactly "shipped deprecated in a release" — no second record of
 * which release deprecated what is kept.
 *
 * **Why "contract surface", never "published surface".** `check-release-intent.ts`
 * already names D-162's concept — the *files* a package compiles into its `dist` —
 * `PublishedSurface`. This file's subject is the *types and identifiers* a
 * consumer compiles against. One word with two meanings inside one check is read
 * as the first meaning.
 *
 * ## The kinds it derives (rows of `contract-surface.md` owned by 186)
 *
 * Every entry is derived from the marker that already publishes its kind, on both
 * sides by the same code — never listed:
 *
 *   * `port:<containerName>` — **frozen**, identity: the interface the name binds.
 *     The population is `check:port-shape`'s: every exported interface carrying
 *     the `Container name:` marker (`publishedPortDeclarations`) in
 *     `packages/contracts/src` or on a module package's declared `./ports`
 *     subpath (`lib/port-population.ts`). There is no `@api` tag. A port absent at
 *     `HEAD` is accepted when **every** method of it carried a parseable
 *     `@deprecated` at the base (owner ruling of 2026-12-01 on #2107, B2): a port's
 *     existence follows its methods.
 *   * `port:<containerName>#<method>` — **stable**, call: every callable member of
 *     the port's type, inherited members included (the checker enumerates them).
 *     Its record and input types are covered by this assertion. A `@deprecated` on
 *     one of its **parameters** licenses that parameter alone (issue #2539): see
 *     *Deprecated parameters* below.
 *   * `hookable:<action>` — **frozen**, identity: the object type of a
 *     `hookableAction(...)` ref exported from contracts. `hookable:<action>#phases`
 *     — **additive-only**: the base phases must all still be offered.
 *     `hookable:<action>#data` and `#outbox` — **additive-only**, read: the hook
 *     data and the outbox data types (the ref's two type arguments).
 *   * `manifest:<field>` — **stable**, write: the manifest-declaration fields 186
 *     owns ({@link OWNED_MANIFEST_FIELDS}), read off `ModuleManifestSchema`'s
 *     input type. Sibling features add their field, and their own kinds, to this
 *     registry in the merge request that ships the kind.
 *   * `host:<key>` — **frozen**, identity: a `CUSTOM_FIELD_HOST_BINDINGS` row's
 *     `table`, `valueColumn` and `ownerModuleId`.
 *
 * ## The kinds it derives (rows owned by 197, WP-15, OQ-7 = A)
 *
 *   * `zone:<name>` — **stable**, identity: each member of the exported
 *     `AdminZoneNameSchema` `z.enum([...])`. A rename is the old name removed, so
 *     it needs the release after one that shipped the member `@deprecated` (the
 *     tag in the member's own doc comment).
 *   * `zone:<name>#props` — **additive-only**, read: the zone's entry in the
 *     exported `AdminZonePropsMap` of the same file. Removed with its zone.
 *   * `zone:<name>#reserved:<id>` — **stable**, identity: each member of a
 *     `RECORD_TAB_HOSTS` row's `reservedIds`, deprecated in the element's own doc
 *     comment. `zone:<name>#defaultTab` — **stable**, identity: the row's
 *     `defaultTab`. Both are removed with their zone. A base that predates the
 *     declaration derives none, so these two kinds have no population floor; a
 *     declaration present but unreadable is a refusal instead.
 *   * `zone:<name>#saveSession` — **stable**, identity: derived only when the row
 *     declares `saveSession: true`, since a contributor's layer-2a panel joins
 *     that Save. `false` and absent are one state and derive nothing, so `true`
 *     to either is the entry removed (a break) and the reverse is an addition.
 *     Deprecated in the property's own doc comment.
 *   * `zone:<name>#scope:<level>` — **stable**, identity: each member of the
 *     row's `scopeLevels`, deprecated in the element's own doc comment. Removing
 *     a level breaks a contribution whose `tab.scopes` names it; adding one does
 *     not. Both follow their zone and, like the two kinds above, have no
 *     population floor (issue #2317: `v0.114.0` has neither). A `saveSession`
 *     that is not `true` or `false`, or a `scopeLevels` that is not an array of
 *     string literals, is a refusal; so is a spread member in the row, or
 *     either field written as a shorthand or a method.
 *
 * ## The mechanism
 *
 * The two trees — `HEAD` and the base release, materialised out of git by the
 * adapter at the bottom of this file — are read into one TypeScript program
 * through a compiler host that serves each tree's files from memory and resolves
 * everything else (`zod`, the lib files) through `HEAD`'s `node_modules`, so a
 * dependency's own type change between the releases is never a finding. A
 * generated probe asserts, per entry present on both sides, one assignability per
 * direction (`[A] extends [Z]`); the checker's `TS2322` on an assertion line is the
 * finding. A guard per type the probe names refuses a side that resolved to `any`,
 * and a sentinel assertion that must fail refuses a checker that reported nothing —
 * either would make every comparison pass vacuously.
 *
 * ## Deprecated parameters (issue #2539)
 *
 * A marker on a parameter tells a caller to stop passing that argument and to keep
 * calling the method. When the parameter comparison of a method fails, it is asked
 * again with the parameters the **base** shipped `@deprecated` taken out of the base
 * signature — or, where `HEAD` still declares one by that name, with `HEAD`'s type
 * for it, optional if the base let a caller leave it out. A method that then compiles
 * is `changed` and not a finding; every other parameter, and the return type, is
 * judged as before. The grammar and the release of each marker at `HEAD` are held as
 * a member's are, under the subject `port:<containerName>#<method>(<parameter>)`.
 *
 * ## Extensible closed sets (ruling D-302)
 *
 * A closed set — an exported alias that is a union of string literals, or a `z.infer`
 * of an exported `z.enum([...])` — may gain a member in a **read** position (a `read`
 * entry, a method's return type) when the **base** release marked the alias
 * `@extensible unknown values: <handling>.` The failing relaxable assertions are
 * compiled a second time against a base whose marked sets carry base ∪ HEAD members
 * (text rewritten at the declaration, so the set is reached through every record
 * and `z.infer` object); one that then compiles is `extended`. A parameter or `write`
 * position is never relaxed, a removed member never licensed, and the handling is
 * frozen while the marker stays (`frozen-contract-changed` on `extensible:<Alias>`).
 *
 * ## Limits, stated rather than discovered
 *
 *   * **Extensible sets**: polarity *inside* a return type is not tracked, so a marked
 *     set used as a mapped-type key in a parameter of a returned function is relaxed
 *     too (the convention forbids marking such a set); a set is identified by its file
 *     and alias (`closedSetKey`), so renaming or moving it drops the licence (strict,
 *     so it fails safe), and two files exporting one alias name never share one.
 *   * **Nominal brands**: a top-level `unique symbol` const is one symbol across the
 *     two trees, keyed by file and name (`shareUniqueSymbols`); a class with private
 *     members is not unified, so one declared in the population would compare as
 *     changed against its own base copy (none is, today).
 *   * **Overloads**: `Parameters<>` and `ReturnType<>` read the **last** overload of
 *     an overloaded method; an incompatible change to an earlier overload passes.
 *   * **Deprecated parameters**: a method whose last signature takes a rest parameter
 *     gets no parameter licence (strict, so it fails safe), and a marker on a
 *     *property* of a record or input type is not read.
 *   * **Dependency types**: both trees resolve one dependency set (`HEAD`'s), so a
 *     contract type that is a dependency's type changes with the dependency and is
 *     not compared.
 *   * **Cross-package port types**: a module port importing **another** module's
 *     `./ports` subpath resolves it at `HEAD` on both sides, since only
 *     `packages/contracts/src` and the `ports/` directories are materialised.
 *
 * This is a pure function over two in-memory trees, the base version, the D-212
 * shape, the ledger and the upgrade note: a fixture enters where a real run
 * enters (issue #130). It is **not** a `packages/cli/src/rules/` rule — the check
 * is `repository-only`, so nothing outside this repository runs it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import {
  collectPortShapeSources,
  publishedPortDeclarations,
} from '@endora-commerce/cli/rules/port-shape.js';
import ts from 'typescript';

import type { SanctionedContractBreak } from '../ledgers/contract-surface-breaks.js';
import { portsPopulationOf } from './port-population.js';

// --- the vocabulary ----------------------------------------------------------

export type ContractTier = 'frozen' | 'stable' | 'additive-only';
export type ContractDirection = 'identity' | 'call' | 'read' | 'write';
export type ContractEntryKind =
  | 'port'
  | 'port-method'
  | 'port-interfaces'
  | 'hookable-action'
  | 'hookable-phases'
  | 'hook-data'
  | 'outbox-data'
  | 'manifest-field'
  | 'host-binding'
  | 'extensible-set'
  | 'admin-zone'
  | 'zone-props'
  | 'record-tab-reserved-id'
  | 'record-tab-default'
  | 'record-tab-save-session'
  | 'record-tab-scope-level';

/**
 * The kinds that must each derive at least one entry on both sides: the 186-owned
 * ones and 197's admin zones. The record-tab host kinds are not here — the base
 * release may predate `RECORD_TAB_HOSTS`, or a host's `saveSession` and
 * `scopeLevels` — and are guarded by refusing a declaration that is present but
 * unreadable.
 */
export const OWNED_KIND_POPULATIONS: readonly ContractEntryKind[] = [
  'port',
  'port-method',
  'hookable-action',
  'manifest-field',
  'host-binding',
  'admin-zone',
  'zone-props',
];

/**
 * The manifest-declaration fields 186 owns (`contract-surface.md`, *Manifest
 * extension fields*). `schemaExtensions` is named in that row and is not a field of
 * `ModuleManifestSchema` on `master`: an entry derives only when the field exists.
 * `erasureActions` is a field a later feature added under that row
 * (`specs/189-command-middleware/` D-296.13); a base release without it reads it as
 * an addition. More listings join it under that row (issue #2243),
 * each written by an overlay or a third-party module in its own manifest and read by
 * the platform as composition input, so removing one or narrowing its schema breaks
 * that manifest at composition:
 * - `ruleCheckActions` (`specs/193-admin-form-extensions/` `contracts/field-rules.md`
 *   §2, issue #2030) decides who owns a rule-check-only action at the form seal, and
 *   an erasure listed there is refused (`erasure-is-writer`);
 * - `buyerSelfServiceActions` (`specs/189-command-middleware/` D-296.14, #2210)
 *   decides which actions the kernel mints a buyer-self-service grant for;
 * - `buyerSelfServiceCalls` (`specs/189-command-middleware/` D-296.15, FR-067, #2249)
 *   lists the owner actions a module may claim as a buyer's own write through the
 *   owner's port; the composer seals it before the first module registers and
 *   refuses an entry that no composed manifest's `buyerSelfServiceActions` lists;
 * - `erasurePorts` (issue #3915) marks the ports an erasure pass uses and the methods
 *   their owner grants; the composer refuses a pass whose port lacks either mark.
 *
 * Four more are the form declarations of `specs/193-admin-form-extensions/` (issue
 * #2305), which any module writes in its own manifest and the form seal reads
 * (`packages/platform/src/kernel/forms/inputs.ts`):
 * - `fieldSets` declares the field set of an entity the module owns, `adminForms` the
 *   forms its screens render;
 * - `formOverrides` changes fields of another module's set, `inputControls` offers a
 *   control the module's admin layer supplies.
 */
export const OWNED_MANIFEST_FIELDS: readonly string[] = [
  'hookableActions',
  'schemaExtensions',
  'erasureActions',
  'ruleCheckActions',
  'buyerSelfServiceActions',
  'buyerSelfServiceCalls',
  'erasurePorts',
  // Issue #2574 — the audit object types whose entries keep their network
  // details in a request that identifies nobody; a module lists its own.
  'keepNetworkDetailsObjectTypes',
  'fieldSets',
  'adminForms',
  'formOverrides',
  'inputControls',
];

export type ContractSurfaceFindingKind =
  | 'contract-removed-without-deprecation'
  | 'contract-changed-without-deprecation'
  | 'frozen-contract-changed'
  | 'additive-contract-narrowed'
  | 'deprecation-unparseable'
  | 'deprecation-backdated'
  | 'contract-break-malformed'
  | 'contract-break-unannounced'
  | 'stale-contract-break'
  | 'spent-contract-break'
  | 'deprecation-postdated'
  | 'extensible-marker-unparseable';

export interface ContractSurfaceFinding {
  readonly kind: ContractSurfaceFindingKind;
  /** The entry id, or the ledger key. */
  readonly subject: string;
  readonly message: string;
}

/** A `@deprecated` tag, normalised to one line, and where it is. */
export interface DeprecationTag {
  /** The tag's text after `@deprecated`, whitespace collapsed. */
  readonly text: string;
  readonly file: string;
  readonly line: number;
}

/** One parameter of a port method's signature. */
export interface MethodParameter {
  readonly name: string;
  readonly optional: boolean;
  readonly rest: boolean;
  readonly deprecation: DeprecationTag | null;
}

/** One declaration of a port method: where its type is, and the parameters of its last signature. */
export interface MethodVariant {
  readonly file: string;
  readonly expression: (ns: string) => string;
  readonly parameters: readonly MethodParameter[];
}

/** One entry of the contract surface on one side. */
export interface ContractSurfaceEntry {
  readonly id: string;
  readonly kind: ContractEntryKind;
  readonly tier: ContractTier;
  readonly direction: ContractDirection;
  /** The symbol a reader and an upgrade note name, e.g. `OrganizationWritePort.create`. */
  readonly symbol: string;
  /** Repository-relative file and 1-based line. */
  readonly file: string;
  readonly line: number;
  /** For an identity entry, the value compared. */
  readonly value?: string;
  /** For a typed entry: the file to import, and the type expression over its namespace. */
  readonly type?: { readonly file: string; readonly expression: (ns: string) => string };
  /**
   * For a method of a container binding several interfaces: every interface that
   * declares it, by name, each compared with its namesake on the other side.
   */
  readonly variants?: ReadonlyMap<string, MethodVariant>;
  /** For a method, every parameter marked `@deprecated`, in any signature of any declaration of it. */
  readonly deprecatedParameters?: readonly { readonly name: string; readonly deprecation: DeprecationTag }[];
  /** For a method or a port's interface set, its port's entry id. */
  readonly port?: string;
  /**
   * For a zone's props, reserved tab ids, default tab, `saveSession` and scope
   * levels: the zone's entry id. An
   * entry whose parent is absent at `HEAD` follows it, and the parent is judged.
   */
  readonly parent?: string;
  readonly deprecation: DeprecationTag | null;
}

/** One side of the comparison: repository-relative paths to source text. */
export interface ContractTree {
  /** Absolute directory the paths are rooted at. The files need not exist there. */
  readonly root: string;
  /** `packages/contracts/src/**` and every module port source, by repository-relative path. */
  readonly files: ReadonlyMap<string, string>;
}

/** The upgrade-note page of the release a live break ships in, both languages. */
export interface UpgradeNotePage {
  readonly version: string;
  readonly en: string | null;
  readonly pl: string | null;
}

export interface ContractSurfaceInput {
  /** The `HEAD` checkout: what everything outside the two trees resolves through. */
  readonly repoRoot: string;
  readonly base: ContractTree;
  readonly head: ContractTree;
  /** The base release tag, e.g. `v0.113.0`. */
  readonly baseTag: string;
  /** The D-212 classification of the branch. */
  readonly shape: 'release' | 'vacuous' | 'ordinary';
  readonly ledger: Readonly<Record<string, SanctionedContractBreak>>;
  /** The page of the first release after the base, or `null` when none exists. */
  readonly upgradeNote: UpgradeNotePage | null;
}

export interface ContractSurfaceResult {
  readonly findings: readonly ContractSurfaceFinding[];
  readonly headEntries: number;
  readonly baseEntries: number;
  readonly deprecatedAtBase: number;
  /** Base entries absent at `HEAD`, accepted or not. */
  readonly removed: readonly string[];
  /** Entries present on both sides that fail their direction, accepted or not. */
  readonly changed: readonly string[];
  /**
   * Entries whose only incompatibility is a member a closed set gained, where the base release
   * marked that set `@extensible` (ruling D-302) — compatible, and printed.
   */
  readonly extended: readonly string[];
  /** Findings a live ledger entry licensed, as `<id> (<D-nnn>)`. */
  readonly ruled: readonly string[];
  /** Ledger entries whose base release has shipped. */
  readonly spent: readonly string[];
  /** How many assertions the probe compiled. */
  readonly assertions: number;
}

export interface ContractSurfaceRefusal {
  readonly reason: string;
}

// --- the deprecation grammar (contract §4) -----------------------------------

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const DEPRECATION_GRAMMAR =
  /^since (\d+\.\d+\.\d+); (?:use \{@link [A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?\} instead|no replacement: \S.*?)\.(?:\s|$)/;

/** The version a deprecation names, or `null` when the tag is not in the grammar. */
export function parseDeprecation(text: string): string | null {
  const match = DEPRECATION_GRAMMAR.exec(text);
  return match === null ? null : (match[1] as string);
}

/** `-1`, `0` or `1`; `null` when either side is not `<major>.<minor>.<patch>`. */
export function compareVersions(a: string, b: string): number | null {
  const left = SEMVER.exec(a);
  const right = SEMVER.exec(b);
  if (left === null || right === null) return null;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(left[i]) - Number(right[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

const TAG = /^v(\d+\.\d+\.\d+)$/;

/** `v0.113.0` → `0.113.0`; `null` for anything that is not a release tag. */
export function versionOfTag(tag: string): string | null {
  return TAG.exec(tag)?.[1] ?? null;
}

/**
 * The releases that may follow `base`: the next patch, minor and major. A new
 * `@deprecated` marker names the release it ships in, which is one of these —
 * never the base (backdated) and never a later one (postdated).
 */
export function nextReleases(base: string): readonly string[] {
  const match = SEMVER.exec(base);
  if (match === null) return [];
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`];
}

// --- extensible closed sets (ruling D-302) -------------------------------------

/** `@extensible unknown values: <handling>.` — the tag text after `@extensible`. */
const EXTENSIBLE_GRAMMAR = /^unknown values: (\S(?:.*\S)?)\.$/;

/** The handling an `@extensible` tag states, or `null` when it is not in the grammar. */
export function parseExtensible(text: string): string | null {
  return EXTENSIBLE_GRAMMAR.exec(text)?.[1] ?? null;
}

/**
 * One closed set a tree declares: an exported type alias that is a union of
 * string literals, or a `z.infer` of an exported `z.enum([...])` in the same file.
 */
export interface ClosedSet {
  readonly alias: string;
  readonly file: string;
  readonly line: number;
  readonly members: readonly string[];
  /** The handling the alias's `@extensible` tag states; `null` when it carries none. */
  readonly handling: string | null;
  /** The text to replace to change the members: the union node, or the `z.enum` array literal. */
  readonly range: { readonly start: number; readonly end: number };
  readonly render: (members: readonly string[]) => string;
}

function tagText(tag: ts.JSDocTag, sf: ts.SourceFile, name: string): string {
  return sf.text
    .slice(tag.getStart(sf), tag.end)
    .replace(/\*\/\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, ''))
    .join(' ')
    .replace(new RegExp(`^@${name}\\s*`), '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Every closed set of a tree, and every `@extensible` tag that is not on one or
 * not in the grammar. Read off the source text alone: the members are literals.
 */
export function closedSets(tree: ContractTree): {
  readonly sets: ReadonlyMap<string, ClosedSet>;
  readonly malformed: readonly ContractSurfaceFinding[];
} {
  const sets = new Map<string, ClosedSet>();
  const malformed: ContractSurfaceFinding[] = [];
  for (const [rel, text] of [...tree.files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!text.includes('@extensible') && !text.includes('z.enum') && !text.includes("'")) continue;
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
    const enums = new Map<string, { members: string[]; node: ts.ArrayLiteralExpression }>();
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      // The convention names an EXPORTED `z.enum`: a set a consumer cannot name
      // is not part of the surface, so a marked alias over a private one is refused.
      if ((ts.getCombinedModifierFlags(statement.declarationList.declarations[0] as ts.Declaration) & ts.ModifierFlags.Export) === 0) {
        continue;
      }
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
        const call = unwrap(declaration.initializer);
        if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) continue;
        if (call.expression.name.text !== 'enum') continue;
        const list = call.arguments[0];
        if (list === undefined || !ts.isArrayLiteralExpression(list)) continue;
        const members = list.elements.map((element) => stringLiteral(element));
        if (members.some((member) => member === null)) continue;
        enums.set(declaration.name.text, { members: members as string[], node: list });
      }
    }
    for (const statement of sf.statements) {
      const tags = ts.getJSDocTags(statement).filter((tag) => tag.tagName.text === 'extensible');
      const line = sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1;
      const refuse = (why: string): void => {
        malformed.push({ kind: 'extensible-marker-unparseable', subject: `${rel}:${String(line)}`, message: why });
      };
      let set: Omit<ClosedSet, 'handling'> | null = null;
      if (
        ts.isTypeAliasDeclaration(statement) &&
        (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0
      ) {
        const type = statement.type;
        const parts = ts.isUnionTypeNode(type) ? type.types : [type];
        const literals = parts.map((part) =>
          ts.isLiteralTypeNode(part) && ts.isStringLiteral(part.literal) ? part.literal.text : null,
        );
        if (literals.length > 0 && literals.every((literal) => literal !== null)) {
          set = {
            alias: statement.name.text,
            file: rel,
            line,
            members: literals as string[],
            range: { start: type.getStart(sf), end: type.end },
            render: (members) => members.map((member) => JSON.stringify(member)).join(' | '),
          };
        } else if (
          ts.isTypeReferenceNode(type) &&
          type.typeName.getText(sf) === 'z.infer' &&
          type.typeArguments?.length === 1 &&
          ts.isTypeQueryNode(type.typeArguments[0] as ts.TypeNode)
        ) {
          const schema = ((type.typeArguments[0] as ts.TypeQueryNode).exprName as ts.EntityName).getText(sf);
          const found = enums.get(schema);
          if (found !== undefined) {
            set = {
              alias: statement.name.text,
              file: rel,
              line,
              members: found.members,
              range: { start: found.node.getStart(sf), end: found.node.end },
              render: (members) => `[${members.map((member) => JSON.stringify(member)).join(', ')}]`,
            };
          }
        }
      }
      if (tags.length === 0) {
        if (set !== null) sets.set(closedSetKey(set), { ...set, handling: null });
        continue;
      }
      if (set === null) {
        refuse(
          '`@extensible` sits on something that is not an exported closed set — a union of string literals, or a ' +
            '`z.infer` of an exported `z.enum([...])` in the same file. Put it on the exported type alias.',
        );
        continue;
      }
      const text = tagText(tags[0] as ts.JSDocTag, sf, 'extensible');
      const handling = parseExtensible(text);
      if (handling === null) {
        refuse(`\`${set.alias}\` reads \`@extensible ${text}\`; the grammar is \`@extensible unknown values: <handling>.\``);
        sets.set(closedSetKey(set), { ...set, handling: null });
        continue;
      }
      sets.set(closedSetKey(set), { ...set, handling });
    }
  }
  return { sets, malformed };
}

/**
 * A closed set's identity: its file and its alias. Two files may export aliases of
 * one name; keyed by the name alone, the first would be widened with — and judged
 * against the handling of — the other. A set moved to another file is therefore a
 * different set, and loses its licence, which is the strict direction.
 */
export function closedSetKey(set: Pick<ClosedSet, 'file' | 'alias'>): string {
  return `${set.file}#${set.alias}`;
}

/** The tree with each named set's members replaced, text only. */
function widenSets(tree: ContractTree, widen: ReadonlyMap<ClosedSet, readonly string[]>): ContractTree {
  const byFile = new Map<string, { set: ClosedSet; members: readonly string[] }[]>();
  for (const [set, members] of widen) byFile.set(set.file, [...(byFile.get(set.file) ?? []), { set, members }]);
  const files = new Map(tree.files);
  for (const [file, edits] of byFile) {
    let text = files.get(file) as string;
    for (const { set, members } of [...edits].sort((a, b) => b.set.range.start - a.set.range.start)) {
      text = text.slice(0, set.range.start) + set.render(members) + text.slice(set.range.end);
    }
    files.set(file, text);
  }
  return { root: tree.root, files };
}

// --- the program --------------------------------------------------------------

const PROBE_NAME = '__contract_surface_probe__.ts';

function normalise(path: string): string {
  return path.split(sep).join('/');
}

function compilerOptions(repoRoot: string): ts.CompilerOptions {
  const configPath = join(repoRoot, 'tsconfig.base.json');
  let paths: ts.MapLike<string[]> | undefined;
  if (existsSync(configPath)) {
    const parsed = ts.parseConfigFileTextToJson(configPath, readFileSync(configPath, 'utf8'));
    const options = (parsed.config as { compilerOptions?: { paths?: ts.MapLike<string[]> } } | undefined)
      ?.compilerOptions;
    paths = options?.paths;
  }
  return {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts'],
    types: [],
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    noEmit: true,
    esModuleInterop: true,
    resolveJsonModule: true,
    allowImportingTsExtensions: true,
    baseUrl: repoRoot,
    ...(paths === undefined ? {} : { paths }),
  };
}

interface Trees {
  readonly repoRoot: string;
  readonly sides: readonly { readonly label: 'base' | 'head'; readonly tree: ContractTree }[];
  /** Absolute path → text, for every file of every tree and the probe. */
  readonly virtual: Map<string, string>;
}

const BRANDS_NAME = '__contract_surface_brands__.ts';

/**
 * Give a `unique symbol` both trees declare one identity.
 *
 * Both trees are read into one program, so `declare const BRAND: unique symbol`
 * in the base copy and in the `HEAD` copy of a file are **two** symbols, and a
 * type branded with it (`readonly [BRAND]: true`) is assignable to neither copy
 * of itself: identical sources compared as changed. That is what reported
 * `CustomerAccountCommandPort.create` and `createStandalone` against `v0.114.0`,
 * whose `options.buyerSelfService` is the branded `BuyerSelfServiceCallGrant`.
 *
 * The brand is a declaration a consumer compiles against, and across releases the
 * same declaration is the same brand — so each top-level `unique symbol` const is
 * rewritten, on both sides, into an import of one shared declaration keyed by its
 * repository-relative file and its name, on the same line (line numbers are
 * reported). A brand renamed or moved is keyed apart and still compares as
 * changed, failing safe, as a renamed closed set does.
 */
function shareUniqueSymbols(rel: string, text: string, brandsPath: string, brands: Map<string, string>): string {
  if (!text.includes('unique symbol')) return text;
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
  let out = '';
  let cursor = 0;
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const list = statement.declarationList;
    if ((list.flags & ts.NodeFlags.Const) === 0) continue;
    const unique = list.declarations.every(
      (declaration) =>
        ts.isIdentifier(declaration.name) &&
        declaration.type !== undefined &&
        ts.isTypeOperatorNode(declaration.type) &&
        declaration.type.operator === ts.SyntaxKind.UniqueKeyword,
    );
    if (!unique || list.declarations.length === 0) continue;
    const names = list.declarations.map((declaration) => (declaration.name as ts.Identifier).text);
    const specifiers = names.map((name) => {
      const key = `${rel}#${name}`;
      let shared = brands.get(key);
      if (shared === undefined) {
        shared = `B${String(brands.size)}`;
        brands.set(key, shared);
      }
      return `${shared} as ${name}`;
    });
    const exported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
    const start = statement.getStart(sf);
    const end = statement.getEnd();
    out +=
      text.slice(cursor, start) +
      `import { ${specifiers.join(', ')} } from ${JSON.stringify(brandsPath)};` +
      (exported ? ` export { ${names.join(', ')} };` : '') +
      '\n'.repeat(text.slice(start, end).split('\n').length - 1);
    cursor = end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

function treesOf(repoRoot: string, base: ContractTree, head: ContractTree): Trees {
  const virtual = new Map<string, string>();
  const brandsPath = normalise(join(repoRoot, 'packages', 'contracts', 'src', BRANDS_NAME));
  const brands = new Map<string, string>();
  for (const tree of [base, head]) {
    for (const [rel, text] of tree.files) {
      virtual.set(normalise(join(tree.root, rel)), shareUniqueSymbols(rel, text, brandsPath, brands));
    }
  }
  if (brands.size > 0) {
    virtual.set(brandsPath, [...brands.values()].map((shared) => `export declare const ${shared}: unique symbol;\n`).join(''));
  }
  return {
    repoRoot: normalise(repoRoot),
    sides: [
      { label: 'base', tree: base },
      { label: 'head', tree: head },
    ],
    virtual,
  };
}

function sideOf(trees: Trees, file: string): ContractTree | null {
  // The longest root first: a base tree materialised inside the checkout must not
  // be read as `HEAD`.
  const sides = [...trees.sides].sort((a, b) => b.tree.root.length - a.tree.root.length);
  for (const { tree } of sides) {
    const root = normalise(tree.root);
    if (file.startsWith(`${root}/`) && tree.files.has(file.slice(root.length + 1))) return tree;
  }
  return null;
}

function createHost(trees: Trees, options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const unresolved: string[] = [];
  const read = (file: string): string | undefined => trees.virtual.get(normalise(file)) ?? ts.sys.readFile(file);
  const exists = (file: string): boolean => trees.virtual.has(normalise(file)) || ts.sys.fileExists(file);

  const inTree = (candidate: string): string | null => {
    const path = normalise(candidate);
    for (const attempt of [path, path.replace(/\.js$/, '.ts'), `${path}.ts`, `${path}/index.ts`]) {
      if (trees.virtual.has(attempt)) return attempt;
    }
    return null;
  };

  const resolveOne = (name: string, containingFile: string): ts.ResolvedModuleFull | undefined => {
    const containing = normalise(containingFile);
    const tree = sideOf(trees, containing);
    if (name.startsWith('.') || isAbsolute(name)) {
      const hit = inTree(isAbsolute(name) ? name : resolve(dirname(containing), name));
      if (hit !== null) return { resolvedFileName: hit, extension: ts.Extension.Ts, isExternalLibraryImport: false };
    }
    // Everything else resolves as `HEAD` would from the same place: the file's
    // mirror in the checkout. A hit inside this tree's own population is mapped
    // back to the tree, so `@endora-commerce/contracts` from a base module port is
    // the base contracts.
    const from =
      tree === null ? containing : normalise(join(trees.repoRoot, containing.slice(normalise(tree.root).length + 1)));
    const resolved = ts.resolveModuleName(name, from, options, ts.sys).resolvedModule;
    if (resolved === undefined) return undefined;
    if (tree !== null) {
      const real = normalise(resolved.resolvedFileName);
      if (real.startsWith(`${trees.repoRoot}/`)) {
        const rel = real.slice(trees.repoRoot.length + 1);
        if (tree.files.has(rel)) {
          return { resolvedFileName: normalise(join(tree.root, rel)), extension: ts.Extension.Ts, isExternalLibraryImport: false };
        }
      }
    }
    return resolved;
  };

  host.fileExists = exists;
  host.readFile = read;
  host.getSourceFile = (fileName, languageVersion) => {
    const text = read(fileName);
    return text === undefined ? undefined : ts.createSourceFile(fileName, text, languageVersion, true);
  };
  host.resolveModuleNameLiterals = (literals, containingFile) =>
    literals.map((literal) => {
      const resolvedModule = resolveOne(literal.text, containingFile);
      if (resolvedModule === undefined && sideOf(trees, normalise(containingFile)) !== null) {
        unresolved.push(`${literal.text} from ${containingFile}`);
      }
      return { resolvedModule };
    });
  (host as ts.CompilerHost & { unresolved: string[] }).unresolved = unresolved;
  return host;
}

// --- deriving the entries -----------------------------------------------------

function deprecationOf(node: ts.Node, file: string): DeprecationTag | null {
  const tag = ts.getJSDocDeprecatedTag(node);
  if (tag === undefined) return null;
  const sf = node.getSourceFile();
  const raw = sf.text.slice(tag.getStart(sf), tag.end);
  const text = raw
    .replace(/\*\/\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, ''))
    .join(' ')
    .replace(/^@deprecated\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, file, line: sf.getLineAndCharacterOfPosition(tag.getStart(sf)).line + 1 };
}

/** The repository-relative path of a file of the tree at `root`. */
function fileWithin(root: string, sf: ts.SourceFile): string {
  const fileName = normalise(sf.fileName);
  return fileName.startsWith(`${root}/`) ? fileName.slice(root.length + 1) : fileName;
}

function parametersOf(signature: ts.Signature, root: string): MethodParameter[] {
  const declaration = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
  return (declaration?.parameters ?? [])
    .filter((parameter) => ts.isParameter(parameter) && parameter.name.getText() !== 'this')
    .map((node) => {
      const parameter = node as ts.ParameterDeclaration;
      return {
        name: parameter.name.getText(),
        optional: parameter.questionToken !== undefined,
        rest: parameter.dotDotDotToken !== undefined,
        deprecation: deprecationOf(parameter, fileWithin(root, parameter.getSourceFile())),
      };
    });
}

/**
 * The base parameters a caller that heeded the base's markers still passes, as a
 * tuple type — or `null` when the base deprecated none of them in the grammar.
 */
function parametersWithoutDeprecated(base: MethodVariant, head: MethodVariant, bType: string, hType: string): string | null {
  const deprecated = (parameter: MethodParameter): boolean =>
    parameter.deprecation !== null && parseDeprecation(parameter.deprecation.text) !== null;
  if (!base.parameters.some(deprecated)) return null;
  if ([...base.parameters, ...head.parameters].some((parameter) => parameter.rest)) return null;
  const elements = base.parameters.flatMap((parameter, index) => {
    if (!deprecated(parameter)) return [{ type: `Parameters<${bType}>[${String(index)}]`, optional: parameter.optional }];
    const now = head.parameters.findIndex((candidate) => candidate.name === parameter.name);
    return now < 0 ? [] : [{ type: `Parameters<${hType}>[${String(now)}]`, optional: parameter.optional }];
  });
  // Only a trailing run of a tuple may be optional; the type of an optional element already carries `undefined`.
  const lastRequired = elements.map((element) => element.optional).lastIndexOf(false);
  return `[${elements.map(({ type }, index) => (index > lastRequired ? `(${type})?` : type)).join(', ')}]`;
}

/**
 * The `@deprecated` tag of the doc comment immediately before `node`, for a node
 * the parser attaches no JSDoc to — an array element (a `z.enum` member, a
 * reserved tab id). Read the same way {@link deprecationOf} reads a tag.
 */
function leadingDeprecationOf(node: ts.Node, sf: ts.SourceFile, file: string): DeprecationTag | null {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
  const doc = [...ranges].reverse().find((range) => sf.text.startsWith('/**', range.pos));
  if (doc === undefined) return null;
  const raw = sf.text.slice(doc.pos, doc.end);
  const at = raw.indexOf('@deprecated');
  if (at < 0) return null;
  const tag = raw.slice(at).replace(/\*\/\s*$/, '').split(/\n\s*\*?\s*(?=@\w)/)[0] as string;
  const text = tag
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, ''))
    .join(' ')
    .replace(/^@deprecated\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, file, line: sf.getLineAndCharacterOfPosition(doc.pos + at).line + 1 };
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function stringLiteral(node: ts.Node | undefined): string | null {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

function propertyName(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

function exportedConsts(sf: ts.SourceFile): ts.VariableDeclaration[] {
  const found: ts.VariableDeclaration[] = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if ((ts.getCombinedModifierFlags(statement.declarationList.declarations[0] as ts.Declaration) & ts.ModifierFlags.Export) === 0) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) found.push(declaration);
    }
  }
  return found;
}

/** `hookableAction<D, O>('action', 'objectType', ['phase', …])`, or `null`. */
function hookableCall(expression: ts.Expression): { action: string; objectType: string; phases: string[] } | null {
  const call = unwrap(expression);
  if (!ts.isCallExpression(call)) return null;
  if (!ts.isIdentifier(call.expression) || call.expression.text !== 'hookableAction') return null;
  const action = stringLiteral(call.arguments[0]);
  const objectType = stringLiteral(call.arguments[1]);
  const phasesNode = call.arguments[2] === undefined ? undefined : unwrap(call.arguments[2]);
  if (action === null || objectType === null || phasesNode === undefined || !ts.isArrayLiteralExpression(phasesNode)) {
    return null;
  }
  const phases = phasesNode.elements.map((element) => stringLiteral(element)).filter((p): p is string => p !== null);
  return { action, objectType, phases };
}

/**
 * The admin zone and record-tab host entries of one contracts file (197 WP-15).
 * Anything the derivation cannot read as literals is reported, never skipped: a
 * zone or a reserved id read as absent would pass every comparison vacuously.
 */
function deriveZoneEntries(rel: string, sf: ts.SourceFile, entries: ContractSurfaceEntry[], unreadable: string[]): void {
  const line = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const consts = exportedConsts(sf);
  const hasPropsMap = sf.statements.some(
    (statement) =>
      ts.isInterfaceDeclaration(statement) &&
      statement.name.text === 'AdminZonePropsMap' &&
      (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0,
  );

  const schema = consts.find((declaration) => (declaration.name as ts.Identifier).text === 'AdminZoneNameSchema');
  if (schema !== undefined) {
    const call = unwrap(schema.initializer as ts.Expression);
    const list =
      ts.isCallExpression(call) &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === 'enum' &&
      call.arguments[0] !== undefined &&
      ts.isArrayLiteralExpression(call.arguments[0])
        ? call.arguments[0]
        : null;
    if (list === null) {
      unreadable.push(`\`AdminZoneNameSchema\` (${rel}:${String(line(schema))}) is not a \`z.enum([...])\` of string literals`);
    } else {
      for (const element of list.elements) {
        const name = stringLiteral(element);
        if (name === null) {
          unreadable.push(`a member of \`AdminZoneNameSchema\` (${rel}:${String(line(element))}) is not a string literal`);
          continue;
        }
        const id = `zone:${name}`;
        entries.push({
          id,
          kind: 'admin-zone',
          tier: 'stable',
          direction: 'identity',
          symbol: `AdminZoneName '${name}'`,
          file: rel,
          line: line(element),
          value: name,
          deprecation: leadingDeprecationOf(element, sf, rel),
        });
        if (!hasPropsMap) continue;
        entries.push({
          id: `${id}#props`,
          kind: 'zone-props',
          tier: 'additive-only',
          direction: 'read',
          symbol: `AdminZonePropsMap['${name}']`,
          file: rel,
          line: line(element),
          type: { file: rel, expression: (ns) => `${ns}.AdminZonePropsMap[${JSON.stringify(name)}]` },
          parent: id,
          deprecation: null,
        });
      }
    }
  }

  const hosts = consts.find((declaration) => (declaration.name as ts.Identifier).text === 'RECORD_TAB_HOSTS');
  if (hosts === undefined) return;
  const table = unwrap(hosts.initializer as ts.Expression);
  if (!ts.isObjectLiteralExpression(table)) {
    unreadable.push(`\`RECORD_TAB_HOSTS\` (${rel}:${String(line(hosts))}) is not an object literal`);
    return;
  }
  for (const property of table.properties) {
    const zone = property.name === undefined ? null : propertyName(property.name);
    const row = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : null;
    const where = `\`RECORD_TAB_HOSTS\` row ${zone === null ? '(unnamed)' : `\`${zone}\``} (${rel}:${String(line(property))})`;
    if (zone === null || row === null || !ts.isObjectLiteralExpression(row)) {
      unreadable.push(`${where} is not a named object literal`);
      continue;
    }
    const field = (name: string): ts.PropertyAssignment | undefined =>
      row.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p.name) === name);
    const reserved = field('reservedIds');
    const reservedList = reserved === undefined ? null : unwrap(reserved.initializer);
    const defaultTab = field('defaultTab');
    const defaultValue = stringLiteral(defaultTab?.initializer);
    const saveSession = field('saveSession');
    const saveSessionValue = saveSession === undefined ? null : unwrap(saveSession.initializer).kind;
    const scopeLevels = field('scopeLevels');
    const scopeList = scopeLevels === undefined ? null : unwrap(scopeLevels.initializer);
    const problems: string[] = [];
    // The two optional fields are read as absent when no assignment names them, so
    // a spread, or a shorthand or method of either name, must not hide one.
    for (const p of row.properties) {
      if (ts.isPropertyAssignment(p)) continue;
      if (ts.isSpreadAssignment(p)) problems.push('a spread member hides what the row declares');
      else if (p.name !== undefined && ['saveSession', 'scopeLevels'].includes(propertyName(p.name) ?? '')) {
        problems.push(`\`${propertyName(p.name) as string}\` is not written as \`name: <literal>\``);
      }
    }
    if (reservedList === null || !ts.isArrayLiteralExpression(reservedList) || reservedList.elements.some((e) => stringLiteral(e) === null)) {
      problems.push('`reservedIds` is not an array of string literals');
    }
    if (defaultTab === undefined || defaultValue === null) {
      problems.push('`defaultTab` is not a string literal');
    }
    if (
      saveSession !== undefined &&
      saveSessionValue !== ts.SyntaxKind.TrueKeyword &&
      saveSessionValue !== ts.SyntaxKind.FalseKeyword
    ) {
      problems.push('`saveSession` is not `true` or `false`');
    }
    if (
      scopeList !== null &&
      (!ts.isArrayLiteralExpression(scopeList) || scopeList.elements.some((e) => stringLiteral(e) === null))
    ) {
      problems.push('`scopeLevels` is not an array of string literals');
    }
    if (problems.length > 0) {
      unreadable.push(`${where}: ${problems.join(', ')}`);
      continue;
    }
    // Every value below was read as a literal above.
    const parent = `zone:${zone}`;
    for (const element of (reservedList as ts.ArrayLiteralExpression).elements) {
      const tabId = stringLiteral(element) as string;
      entries.push({
        id: `${parent}#reserved:${tabId}`,
        kind: 'record-tab-reserved-id',
        tier: 'stable',
        direction: 'identity',
        symbol: `RECORD_TAB_HOSTS['${zone}'].reservedIds '${tabId}'`,
        file: rel,
        line: line(element),
        value: tabId,
        parent,
        deprecation: leadingDeprecationOf(element, sf, rel),
      });
    }
    entries.push({
      id: `${parent}#defaultTab`,
      kind: 'record-tab-default',
      tier: 'stable',
      direction: 'identity',
      symbol: `RECORD_TAB_HOSTS['${zone}'].defaultTab`,
      file: rel,
      line: line(defaultTab as ts.PropertyAssignment),
      value: defaultValue as string,
      parent,
      deprecation: deprecationOf(defaultTab as ts.PropertyAssignment, rel),
    });
    // `true` is the row; `false` and absent are one state, no session, so going
    // from `true` to either is the row removed and the reverse is a row added.
    if (saveSession !== undefined && saveSessionValue === ts.SyntaxKind.TrueKeyword) {
      entries.push({
        id: `${parent}#saveSession`,
        kind: 'record-tab-save-session',
        tier: 'stable',
        direction: 'identity',
        symbol: `RECORD_TAB_HOSTS['${zone}'].saveSession`,
        file: rel,
        line: line(saveSession),
        value: 'true',
        parent,
        deprecation: deprecationOf(saveSession, rel),
      });
    }
    if (scopeList !== null && ts.isArrayLiteralExpression(scopeList)) {
      for (const element of scopeList.elements) {
        const level = stringLiteral(element) as string;
        entries.push({
          id: `${parent}#scope:${level}`,
          kind: 'record-tab-scope-level',
          tier: 'stable',
          direction: 'identity',
          symbol: `RECORD_TAB_HOSTS['${zone}'].scopeLevels '${level}'`,
          file: rel,
          line: line(element),
          value: level,
          parent,
          deprecation: leadingDeprecationOf(element, sf, rel),
        });
      }
    }
  }
}

/**
 * The admin zone and record-tab host entries of a tree, read off its contracts
 * sources alone — the literal reads {@link deriveZoneEntries} makes inside the
 * comparison, without compiling a program. For a test over the current tree.
 */
export function deriveZoneSurface(tree: ContractTree): {
  readonly entries: readonly ContractSurfaceEntry[];
  readonly unreadable: readonly string[];
} {
  const entries: ContractSurfaceEntry[] = [];
  const unreadable: string[] = [];
  for (const [rel, text] of [...tree.files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!rel.startsWith('packages/contracts/src/') || !/\.tsx?$/.test(rel)) continue;
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
    deriveZoneEntries(rel, sf, entries, unreadable);
  }
  return { entries, unreadable };
}

function deriveEntries(
  tree: ContractTree,
  program: ts.Program,
): { readonly entries: ContractSurfaceEntry[]; readonly unreadable: string[] } {
  const checker = program.getTypeChecker();
  const entries: ContractSurfaceEntry[] = [];
  const unreadable: string[] = [];
  const root = normalise(tree.root);
  /**
   * Container name → every interface it binds. One registration may implement
   * several published interfaces (`pricingService` binds six), so the container
   * is the entry and its value is the **set** of interfaces.
   */
  const ports = new Map<
    string,
    { rel: string; node: ts.InterfaceDeclaration; declared: { interfaceName: string; line: number } }[]
  >();

  for (const [rel, text] of [...tree.files].sort(([a], [b]) => a.localeCompare(b))) {
    const sf = program.getSourceFile(`${root}/${rel}`);
    if (sf === undefined) continue;

    // Ports: the marker decides, through the one function `check:port-shape` uses.
    for (const declared of publishedPortDeclarations(rel, text)) {
      if (!declared.exported) continue;
      const node = sf.statements.find(
        (statement): statement is ts.InterfaceDeclaration =>
          ts.isInterfaceDeclaration(statement) && statement.name.text === declared.interfaceName,
      );
      if (node === undefined) continue;
      for (const container of declared.containers) {
        const bound = ports.get(container) ?? [];
        bound.push({ rel, node, declared });
        ports.set(container, bound);
      }
    }

    if (!rel.startsWith('packages/contracts/src/')) continue;

    deriveZoneEntries(rel, sf, entries, unreadable);

    for (const declaration of exportedConsts(sf)) {
      const constName = (declaration.name as ts.Identifier).text;
      const initializer = unwrap(declaration.initializer as ts.Expression);
      const line = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

      // Hookable actions: a ref, or an object of refs.
      const refs: { path: string; node: ts.Node; call: NonNullable<ReturnType<typeof hookableCall>> }[] = [];
      const direct = hookableCall(initializer);
      if (direct !== null) refs.push({ path: '', node: declaration, call: direct });
      if (ts.isObjectLiteralExpression(initializer)) {
        for (const property of initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const name = propertyName(property.name);
          const call = hookableCall(property.initializer);
          if (name !== null && call !== null) refs.push({ path: `[${JSON.stringify(name)}]`, node: property, call });
        }
      }
      for (const ref of refs) {
        const id = `hookable:${ref.call.action}`;
        const symbol = `${constName}${ref.path === '' ? '' : `.${JSON.parse(ref.path.slice(1, -1)) as string}`}`;
        const deprecation = deprecationOf(ref.node, rel);
        const typeOf = (key: 'data' | 'outbox') => (ns: string) =>
          `NonNullable<(typeof ${ns}.${constName})${ref.path}['__types']>['${key}']`;
        entries.push(
          { id, kind: 'hookable-action', tier: 'frozen', direction: 'identity', symbol, file: rel, line: line(ref.node), value: ref.call.objectType, deprecation },
          {
            id: `${id}#phases`, kind: 'hookable-phases', tier: 'additive-only', direction: 'write', symbol, file: rel,
            line: line(ref.node), value: [...ref.call.phases].sort().join(','), deprecation,
          },
          { id: `${id}#data`, kind: 'hook-data', tier: 'additive-only', direction: 'read', symbol, file: rel, line: line(ref.node), type: { file: rel, expression: typeOf('data') }, deprecation },
          { id: `${id}#outbox`, kind: 'outbox-data', tier: 'additive-only', direction: 'read', symbol, file: rel, line: line(ref.node), type: { file: rel, expression: typeOf('outbox') }, deprecation },
        );
      }

      // Extensible host table: `CUSTOM_FIELD_HOST_BINDINGS`.
      if (constName === 'CUSTOM_FIELD_HOST_BINDINGS' && ts.isObjectLiteralExpression(initializer)) {
        for (const property of initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const key = propertyName(property.name);
          const row = unwrap(property.initializer);
          if (key === null || !ts.isObjectLiteralExpression(row)) continue;
          const field = (name: string): string =>
            stringLiteral(
              row.properties.find(
                (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p.name) === name,
              )?.initializer,
            ) ?? '?';
          entries.push({
            id: `host:${key}`,
            kind: 'host-binding',
            tier: 'frozen',
            direction: 'identity',
            symbol: `CUSTOM_FIELD_HOST_BINDINGS.${key}`,
            file: rel,
            line: line(property),
            value: `table=${field('table')} valueColumn=${field('valueColumn')} ownerModuleId=${field('ownerModuleId')}`,
            deprecation: deprecationOf(property, rel),
          });
        }
      }

      // Manifest extension fields: `ModuleManifestSchema`'s input type.
      if (constName === 'ModuleManifestSchema') {
        const fields = new Set<string>();
        const visit = (node: ts.Node): void => {
          if (fields.size > 0) return;
          if (ts.isCallExpression(node)) {
            const argument = node.arguments[0];
            if (
              ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === 'object' &&
              argument !== undefined &&
              ts.isObjectLiteralExpression(argument)
            ) {
              for (const property of argument.properties) {
                const name = property.name === undefined ? null : propertyName(property.name);
                if (name !== null) fields.add(name);
              }
              return;
            }
          }
          node.forEachChild(visit);
        };
        visit(initializer);
        for (const field of OWNED_MANIFEST_FIELDS) {
          if (!fields.has(field)) continue;
          entries.push({
            id: `manifest:${field}`,
            kind: 'manifest-field',
            tier: 'stable',
            direction: 'write',
            symbol: `ModuleManifest.${field}`,
            file: rel,
            line: line(declaration),
            type: { file: rel, expression: (ns) => `z.input<typeof ${ns}.ModuleManifestSchema>[${JSON.stringify(field)}]` },
            deprecation: null,
          });
        }
      }
    }
  }

  for (const [container, bound] of [...ports].sort(([a], [b]) => a.localeCompare(b))) {
    bound.sort((a, b) => a.declared.interfaceName.localeCompare(b.declared.interfaceName));
    const first = bound[0]!;
    const portId = `port:${container}`;
    // The container name is the frozen identity; the interfaces it binds are an
    // additive-only set beside it (architect ruling of 2026-12-02 on T040): an
    // aggregate gaining an interface is compatible, losing one is not.
    entries.push(
      {
        id: portId,
        kind: 'port',
        tier: 'frozen',
        direction: 'identity',
        symbol: bound.map((b) => b.declared.interfaceName).join(' & '),
        file: first.rel,
        line: first.declared.line,
        value: container,
        deprecation: deprecationOf(first.node, first.rel),
      },
      {
        id: `${portId}#interfaces`,
        kind: 'port-interfaces',
        tier: 'additive-only',
        direction: 'write',
        symbol: bound.map((b) => b.declared.interfaceName).join(' & '),
        file: first.rel,
        line: first.declared.line,
        value: bound.map((b) => b.declared.interfaceName).join(','),
        port: portId,
        deprecation: null,
      },
    );
    // A method two bound interfaces both declare is the same member of the one
    // registration; it is one entry, and every declaration of it is compared
    // with its namesake on the other side.
    const methods = new Map<
      string,
      ContractSurfaceEntry & {
        variants: Map<string, MethodVariant>;
        deprecatedParameters: { name: string; deprecation: DeprecationTag }[];
      }
    >();
    for (const { rel, node, declared } of bound) {
      const symbol = checker.getSymbolAtLocation(node.name);
      const members =
        symbol === undefined ? [] : checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol));
      for (const member of members) {
        const name = member.getName();
        const declaration = member.valueDeclaration ?? member.declarations?.[0];
        if (declaration === undefined) continue;
        const memberType = checker.getTypeOfSymbolAtLocation(member, declaration);
        const signatures = checker.getNonNullableType(memberType).getCallSignatures();
        if (signatures.length === 0) continue;
        const perSignature = signatures.map((signature) => parametersOf(signature, root));
        // `Parameters<>` reads the last signature, so the licence does too; a marker is held to the grammar on each.
        const parameters = perSignature.at(-1) ?? [];
        const marked = perSignature
          .flat()
          .flatMap((parameter) =>
            parameter.deprecation === null ? [] : [{ name: parameter.name, deprecation: parameter.deprecation }],
          );
        const expression = (ns: string): string => `${ns}.${declared.interfaceName}[${JSON.stringify(name)}]`;
        const existing = methods.get(name);
        if (existing !== undefined) {
          existing.variants.set(declared.interfaceName, { file: rel, expression, parameters });
          // An inherited member is one declaration seen through several interfaces.
          const seen = new Set(existing.deprecatedParameters.map(({ deprecation: d }) => `${d.file}:${String(d.line)}`));
          existing.deprecatedParameters.push(
            ...marked.filter(({ deprecation: d }) => !seen.has(`${d.file}:${String(d.line)}`)),
          );
          continue;
        }
        const memberSf = declaration.getSourceFile();
        const memberFile = fileWithin(root, memberSf);
        methods.set(name, {
          id: `${portId}#${name}`,
          kind: 'port-method',
          tier: 'stable',
          direction: 'call',
          symbol: `${declared.interfaceName}.${name}`,
          file: memberFile,
          line: memberSf.getLineAndCharacterOfPosition(declaration.getStart(memberSf)).line + 1,
          type: { file: rel, expression },
          variants: new Map([[declared.interfaceName, { file: rel, expression, parameters }]]),
          deprecatedParameters: marked,
          port: portId,
          deprecation: deprecationOf(declaration, memberFile),
        });
      }
    }
    entries.push(...methods.values());
  }
  return { entries, unreadable };
}

// --- the probe ----------------------------------------------------------------

interface Assertion {
  readonly line: number;
  readonly entry: string;
  /**
   * `guard` lines must compile; `check` lines are the comparisons; `sentinel` must fail. A `licence`
   * line follows the parameter comparison it answers for: that comparison without the parameters
   * the base shipped `@deprecated` (issue #2539).
   */
  readonly role: 'guard' | 'check' | 'sentinel' | 'licence';
  readonly label: string;
  /**
   * A comparison in a read position — a `read` entry, or a method's return type — which an
   * extensible closed set the base marked may relax (ruling D-302). Never a parameter or `write`.
   */
  readonly relaxable?: boolean;
}

function buildProbe(
  trees: Trees,
  pairs: readonly { readonly base: ContractSurfaceEntry; readonly head: ContractSurfaceEntry }[],
): { text: string; assertions: Assertion[] } {
  const namespaces = new Map<string, string>();
  const lines: string[] = [
    "import type { z } from 'zod';",
  ];
  const nsOf = (tree: ContractTree, file: string): string => {
    const path = normalise(join(tree.root, file)).replace(/\.ts$/, '');
    let ns = namespaces.get(path);
    if (ns === undefined) {
      ns = `N${String(namespaces.size)}`;
      namespaces.set(path, ns);
      lines.push(`import type * as ${ns} from ${JSON.stringify(path)};`);
    }
    return ns;
  };
  const base = trees.sides[0]!.tree;
  const head = trees.sides[1]!.tree;
  const body: { text: string; assertion: Omit<Assertion, 'line'> }[] = [];
  let counter = 0;
  const push = (text: (name: string) => string, assertion: Omit<Assertion, 'line'>): void => {
    counter += 1;
    body.push({ text: text(`_a${String(counter)}`), assertion });
  };

  push((n) => `const ${n}: true = null! as Ok<{ readonly a: 1 }, { readonly b: 1 }>;`, {
    entry: '(sentinel)',
    role: 'sentinel',
    label: 'sentinel',
  });

  const typed: { b: ContractSurfaceEntry; h: ContractSurfaceEntry; bType: string; hType: string; heeded?: string | null }[] = [];
  for (const { base: b, head: h } of pairs) {
    if (b.type === undefined || h.type === undefined) continue;
    const shared = [...(b.variants?.keys() ?? [])].filter((name) => h.variants?.has(name) === true);
    if (shared.length > 0) {
      for (const name of shared.sort()) {
        const bv = b.variants?.get(name) as MethodVariant;
        const hv = h.variants?.get(name) as MethodVariant;
        const [bType, hType] = [bv.expression(nsOf(base, bv.file)), hv.expression(nsOf(head, hv.file))];
        typed.push({ b, h, bType, hType, heeded: parametersWithoutDeprecated(bv, hv, bType, hType) });
      }
      continue;
    }
    typed.push({ b, h, bType: b.type.expression(nsOf(base, b.type.file)), hType: h.type.expression(nsOf(head, h.type.file)) });
  }

  for (const { b, h, bType, hType, heeded = null } of typed) {
    push((n) => `const ${n}: false = null! as IsAny<${bType}>;`, { entry: b.id, role: 'guard', label: 'base' });
    push((n) => `const ${n}: false = null! as IsAny<${hType}>;`, { entry: h.id, role: 'guard', label: 'HEAD' });
    if (b.direction === 'call') {
      push((n) => `const ${n}: true = null! as Ok<Parameters<${bType}>, Parameters<${hType}>>;`, {
        entry: b.id,
        role: 'check',
        label: 'the base parameters are no longer accepted',
      });
      if (heeded !== null) {
        push((n) => `const ${n}: true = null! as Ok<${heeded}, Parameters<${hType}>>;`, {
          entry: b.id,
          role: 'licence',
          label: 'the base parameters without the deprecated ones',
        });
      }
      push((n) => `const ${n}: true = null! as Ok<ReturnType<${hType}>, ReturnType<${bType}>>;`, {
        entry: b.id,
        role: 'check',
        label: 'the return type is wider than the base one',
        relaxable: true,
      });
    } else if (b.direction === 'read') {
      push((n) => `const ${n}: true = null! as Ok<${hType}, ${bType}>;`, {
        entry: b.id,
        role: 'check',
        label: 'the type a consumer reads no longer satisfies the base type',
        relaxable: true,
      });
    } else if (b.direction === 'write') {
      push((n) => `const ${n}: true = null! as Ok<${bType}, ${hType}>;`, {
        entry: b.id,
        role: 'check',
        label: 'a value a consumer could supply at the base is refused',
      });
    }
  }

  lines.push('type Ok<A, Z> = [A] extends [Z] ? true : false;');
  lines.push('type IsAny<T> = 0 extends 1 & T ? true : false;');
  lines.push('export {};');
  const assertions: Assertion[] = [];
  for (const { text, assertion } of body) {
    lines.push(text);
    assertions.push({ ...assertion, line: lines.length });
  }
  return { text: `${lines.join('\n')}\n`, assertions };
}

// --- the analysis -------------------------------------------------------------

function upgradeSection(page: string, anchor: string): string | null {
  const lines = page.split('\n');
  const start = lines.findIndex((line) => /^#{1,6}\s/.test(line) && line.includes(`{#${anchor}}`));
  if (start < 0) return null;
  const level = /^(#{1,6})\s/.exec(lines[start] as string)?.[1]?.length ?? 6;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const heading = /^(#{1,6})\s/.exec(lines[i] as string);
    if (heading !== null && (heading[1] as string).length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

const LICENSABLE: ReadonlySet<string> = new Set([
  'contract-removed-without-deprecation',
  'contract-changed-without-deprecation',
  'frozen-contract-changed',
  'additive-contract-narrowed',
]);

/**
 * Compile the probe against one pair of trees and answer which assertion lines
 * failed. A guard that failed, a diagnostic that is not an assignability failure
 * on an assertion line, or a sentinel that compiled is a refusal.
 */
function runProbe(
  trees: Trees,
  options: ts.CompilerOptions,
  roots: readonly string[],
  probe: { readonly text: string; readonly assertions: readonly Assertion[] },
  probePath: string,
  host: ts.CompilerHost,
  oldProgram?: ts.Program,
): { readonly failed: Set<number> } | ContractSurfaceRefusal {
  trees.virtual.set(probePath, probe.text);
  const probeProgram = ts.createProgram({
    rootNames: [...roots, probePath],
    options,
    host,
    ...(oldProgram === undefined ? {} : { oldProgram }),
  });
  const probeFile = probeProgram.getSourceFile(probePath);
  if (probeFile === undefined) return { reason: 'the probe program could not be created' };
  const failed = new Set<number>();
  for (const diagnostic of probeProgram.getSemanticDiagnostics(probeFile)) {
    const line =
      diagnostic.start === undefined ? 0 : probeFile.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
    const assertion = probe.assertions.find((candidate) => candidate.line === line);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
    if (assertion === undefined || assertion.role === 'guard' || diagnostic.code !== 2322) {
      return {
        reason:
          `the probe did not compile as a comparison (line ${String(line)}` +
          `${assertion === undefined ? '' : `, ${assertion.entry} ${assertion.label}`}: TS${String(diagnostic.code)} ${message})`,
      };
    }
    failed.add(line);
  }
  const sentinel = probe.assertions.find((assertion) => assertion.role === 'sentinel') as Assertion;
  if (!failed.has(sentinel.line)) {
    return { reason: 'the probe\'s sentinel assertion compiled — the checker reported nothing, so no comparison was made' };
  }
  return { failed };
}

/** The comparison. Exit-2 conditions come back as a refusal, never as an empty pass. */
export function compareContractSurface(
  input: ContractSurfaceInput,
): ContractSurfaceResult | ContractSurfaceRefusal {
  const baseVersion = versionOfTag(input.baseTag);
  if (baseVersion === null) {
    return { reason: `the contract base \`${input.baseTag}\` is not a \`v<major>.<minor>.<patch>\` release tag` };
  }
  if (input.base.files.size === 0) return { reason: `the base tree of \`${input.baseTag}\` holds no contract source` };
  if (input.head.files.size === 0) return { reason: 'the HEAD tree holds no contract source' };

  const trees = treesOf(input.repoRoot, input.base, input.head);
  const options = compilerOptions(input.repoRoot);
  const host = createHost(trees, options);
  const roots = [...trees.virtual.keys()];
  let program: ts.Program;
  try {
    program = ts.createProgram({ rootNames: roots, options, host });
  } catch (error) {
    return { reason: `the program over both trees could not be created: ${(error as Error).message}` };
  }
  const unresolved = (host as ts.CompilerHost & { unresolved: string[] }).unresolved;
  if (unresolved.length > 0) {
    return {
      reason:
        `${String(unresolved.length)} import(s) of the two trees resolve to nothing (first: ` +
        `${unresolved[0] as string}) — a type behind them would read as \`any\` and every ` +
        'comparison through it would pass',
    };
  }

  const baseDerived = deriveEntries(input.base, program);
  const headDerived = deriveEntries(input.head, program);
  for (const [label, derived] of [
    [`the base tree of \`${input.baseTag}\``, baseDerived],
    ['the HEAD tree', headDerived],
  ] as const) {
    if (derived.unreadable.length > 0) {
      return {
        reason:
          `${label} declares contract-surface entries it cannot read as literals — ${derived.unreadable.join('; ')}. ` +
          'An entry read as absent would pass every comparison vacuously.',
      };
    }
  }
  const baseEntries = baseDerived.entries;
  const headEntries = headDerived.entries;
  for (const kind of OWNED_KIND_POPULATIONS) {
    if (!baseEntries.some((entry) => entry.kind === kind)) {
      return { reason: `the base population of \`${kind}\` entries is empty at \`${input.baseTag}\`` };
    }
    if (!headEntries.some((entry) => entry.kind === kind)) {
      return { reason: `the HEAD population of \`${kind}\` entries is empty` };
    }
  }

  const baseById = new Map(baseEntries.map((entry) => [entry.id, entry]));
  const headById = new Map(headEntries.map((entry) => [entry.id, entry]));
  const pairs = baseEntries
    .filter((entry) => headById.has(entry.id))
    .map((entry) => ({ base: entry, head: headById.get(entry.id) as ContractSurfaceEntry }));

  const probe = buildProbe(trees, pairs);
  const probePath = normalise(join(input.repoRoot, 'packages', 'contracts', 'src', PROBE_NAME));
  const strict = runProbe(trees, options, roots, probe, probePath, host, program);
  if ('reason' in strict) return strict;
  const failedLines = strict.failed;
  const checks = probe.assertions.filter((assertion) => assertion.role === 'check');
  if (checks.length === 0) return { reason: 'the probe compiled no assertion — no typed entry is present on both sides' };

  // Extensible closed sets (ruling D-302). A set the BASE release marked may gain
  // members in a read position: the failing relaxable assertions are compiled
  // again against a base whose marked sets carry base ∪ HEAD members, and one that
  // then compiles is `extended`, not a finding. The licence is the base's, as a
  // deprecation is: a consumer was told to keep a default branch only if a
  // release shipped the marker.
  const baseSets = closedSets(input.base);
  const headSets = closedSets(input.head);
  const extended: string[] = [];
  const widen = new Map<ClosedSet, readonly string[]>();
  for (const set of baseSets.sets.values()) {
    if (set.handling === null) continue;
    const now = headSets.sets.get(closedSetKey(set));
    if (now === undefined || now.members.every((member) => set.members.includes(member))) continue;
    widen.set(set, [...set.members, ...now.members.filter((member) => !set.members.includes(member))]);
  }
  const relaxableFailures = checks.filter((assertion) => assertion.relaxable === true && failedLines.has(assertion.line));
  if (widen.size > 0 && relaxableFailures.length > 0) {
    const relaxedTrees = treesOf(input.repoRoot, widenSets(input.base, widen), input.head);
    const relaxedHost = createHost(relaxedTrees, options);
    const relaxed = runProbe(relaxedTrees, options, [...relaxedTrees.virtual.keys()], probe, probePath, relaxedHost);
    if ('reason' in relaxed) return { reason: `the probe relaxed for the extensible sets: ${relaxed.reason}` };
    for (const assertion of relaxableFailures) {
      if (relaxed.failed.has(assertion.line)) continue;
      failedLines.delete(assertion.line);
      if (!checks.some((other) => other.entry === assertion.entry && failedLines.has(other.line))) {
        extended.push(assertion.entry);
      }
    }
  }
  // The handling is frozen while the marker stays; adding or removing the marker
  // is compatible, so only a set marked on both sides is compared.
  const handlingChanges: ContractSurfaceFinding[] = [];
  for (const set of baseSets.sets.values()) {
    const now = headSets.sets.get(closedSetKey(set));
    if (set.handling === null || now?.handling == null || now.handling === set.handling) continue;
    handlingChanges.push({
      kind: 'frozen-contract-changed',
      subject: `extensible:${set.alias}`,
      message:
        `handled an unknown value as \`${set.handling}\` at \`${input.baseTag}\` and as \`${now.handling}\` at HEAD ` +
        `(${now.file}:${String(now.line)}). A consumer implemented the old handling; change it through a deprecation ` +
        'or a ruled break.',
    });
  }

  const raw: ContractSurfaceFinding[] = [...handlingChanges, ...headSets.malformed];
  const removed: string[] = [];
  const changed = new Set<string>();
  const deprecatedAt = (entry: ContractSurfaceEntry | undefined): boolean =>
    entry?.deprecation != null && parseDeprecation(entry.deprecation.text) !== null;

  // Removals.
  for (const entry of baseEntries) {
    if (headById.has(entry.id)) continue;
    removed.push(entry.id);
    if (entry.kind === 'port-interfaces' && entry.port !== undefined && !headById.has(entry.port)) continue;
    // A zone's props and record-tab host rows follow the zone, which is judged.
    if (entry.parent !== undefined && !headById.has(entry.parent)) continue;
    if (entry.kind === 'port') {
      const methods = baseEntries.filter((candidate) => candidate.port === entry.id && candidate.kind === 'port-method');
      if (methods.every((method) => deprecatedAt(method))) continue;
      raw.push({
        kind: 'frozen-contract-changed',
        subject: entry.id,
        message:
          `is absent at HEAD; at \`${input.baseTag}\` it bound \`${entry.symbol}\` (${entry.file}). A port may ` +
          'be removed whole only when every one of its methods shipped `@deprecated` in the base release.',
      });
      continue;
    }
    if (entry.tier === 'stable') {
      if (deprecatedAt(entry)) continue;
      raw.push({
        kind: 'contract-removed-without-deprecation',
        subject: entry.id,
        message:
          `is absent at HEAD and \`${input.baseTag}\` did not ship it \`@deprecated\` (${entry.file}:${String(entry.line)}). ` +
          'Deprecate it in this release and remove it in the next one.',
      });
    } else if (entry.tier === 'frozen') {
      raw.push({
        kind: 'frozen-contract-changed',
        subject: entry.id,
        message: `is absent at HEAD; at \`${input.baseTag}\` it was \`${entry.value ?? entry.symbol}\` (${entry.file}). A frozen entry does not change.`,
      });
    } else {
      raw.push({
        kind: 'additive-contract-narrowed',
        subject: entry.id,
        message: `is absent at HEAD (${entry.file} at \`${input.baseTag}\`). An additive-only entry only grows.`,
      });
    }
  }

  // Identity and set comparisons.
  for (const { base, head } of pairs) {
    const isSet = base.kind === 'hookable-phases' || base.kind === 'port-interfaces';
    if (base.direction !== 'identity' && !isSet) continue;
    if (isSet) {
      const now = new Set((head.value ?? '').split(',').filter(Boolean));
      const lost = (base.value ?? '').split(',').filter((phase) => phase !== '' && !now.has(phase));
      if (lost.length === 0) continue;
      changed.add(base.id);
      raw.push({
        kind: 'additive-contract-narrowed',
        subject: base.id,
        message: `no longer offers ${lost.map((phase) => `\`${phase}\``).join(', ')} (${head.file}:${String(head.line)}). An additive-only set only grows.`,
      });
      continue;
    }
    if (base.value === head.value) continue;
    changed.add(base.id);
    if (base.tier === 'stable') {
      if (deprecatedAt(base)) continue;
      raw.push({
        kind: 'contract-changed-without-deprecation',
        subject: base.id,
        message:
          `was \`${base.value ?? ''}\` at \`${input.baseTag}\` and is \`${head.value ?? ''}\` at HEAD ` +
          `(${head.file}:${String(head.line)}), and \`${input.baseTag}\` did not ship it \`@deprecated\`.`,
      });
      continue;
    }
    raw.push({
      kind: 'frozen-contract-changed',
      subject: base.id,
      message: `was \`${base.value ?? ''}\` at \`${input.baseTag}\` and is \`${head.value ?? ''}\` at HEAD (${head.file}:${String(head.line)}).`,
    });
  }

  // Typed comparisons.
  for (const assertion of checks) {
    if (!failedLines.has(assertion.line)) continue;
    const base = baseById.get(assertion.entry) as ContractSurfaceEntry;
    const head = headById.get(assertion.entry) as ContractSurfaceEntry;
    if (changed.has(base.id) && raw.some((finding) => finding.subject === base.id)) continue;
    changed.add(base.id);
    if (base.tier === 'stable') {
      if (deprecatedAt(base)) continue;
      // The licence of a comparison is the line after it.
      const licence = probe.assertions.find(({ role, line }) => role === 'licence' && line === assertion.line + 1);
      if (licence !== undefined && !failedLines.has(licence.line)) continue;
      raw.push({
        kind: 'contract-changed-without-deprecation',
        subject: base.id,
        message:
          `${assertion.label} (${head.file}:${String(head.line)}), and \`${input.baseTag}\` did not ship it ` +
          '`@deprecated`. Add the change compatibly (an optional parameter, a narrower return), or deprecate it first.',
      });
    } else {
      raw.push({
        kind: 'additive-contract-narrowed',
        subject: base.id,
        message: `${assertion.label} (${head.file}:${String(head.line)}). An additive-only entry only grows.`,
      });
    }
  }

  // The grammar, and backdating, of every marker at HEAD.
  const informative = new Set<ContractEntryKind>(['hookable-phases', 'hook-data', 'outbox-data', 'port-interfaces']);
  const markers = headEntries
    .filter((entry) => !informative.has(entry.kind))
    .flatMap((entry) => [
      ...(entry.deprecation === null
        ? []
        : [{ id: entry.id, deprecation: entry.deprecation, shipped: deprecatedAt(baseById.get(entry.id)) }]),
      ...(entry.deprecatedParameters ?? []).map(({ name, deprecation }) => ({
        id: `${entry.id}(${name})`,
        deprecation,
        shipped: (baseById.get(entry.id)?.deprecatedParameters ?? []).some(
          (parameter) => parameter.name === name && parseDeprecation(parameter.deprecation.text) !== null,
        ),
      })),
    ]);
  for (const entry of markers) {
    const version = parseDeprecation(entry.deprecation.text);
    if (version === null) {
      raw.push({
        kind: 'deprecation-unparseable',
        subject: entry.id,
        message:
          `${entry.deprecation.file}:${String(entry.deprecation.line)} reads \`@deprecated ${entry.deprecation.text}\`; ` +
          'the grammar is `@deprecated since <x.y.z>; use {@link Symbol[.member]} instead.` or ' +
          '`@deprecated since <x.y.z>; no replacement: <reason>.`',
      });
      continue;
    }
    if (entry.shipped) continue;
    if ((compareVersions(version, baseVersion) ?? 1) > 0 && !nextReleases(baseVersion).includes(version)) {
      raw.push({
        kind: 'deprecation-postdated',
        subject: entry.id,
        message:
          `is new at HEAD and names ${version}, which is not a release that can follow \`${input.baseTag}\` ` +
          `(${nextReleases(baseVersion).join(', ')}) — the version is the release the marker ships in.`,
      });
      continue;
    }
    if ((compareVersions(version, baseVersion) ?? 1) <= 0) {
      raw.push({
        kind: 'deprecation-backdated',
        subject: entry.id,
        message:
          `is new at HEAD and names ${version}, but \`${input.baseTag}\` did not carry it — the version is the ` +
          'release the marker ships in, which is the next one.',
      });
    }
  }

  // The ledger (D-293.7).
  const findings: ContractSurfaceFinding[] = [];
  const ruled: string[] = [];
  const spent: string[] = [];
  const live = new Map<string, SanctionedContractBreak>();
  for (const [id, entry] of Object.entries(input.ledger)) {
    const malformed: string[] = [];
    // A numbered item of a ruling (`D-296.15`) is a D-number too (spec 189 D-296.15).
    if (!/^D-\d{3,}(?:\.\d+)?$/.test(entry.ruling)) malformed.push('`ruling` is not `D-nnn` or `D-nnn.n`');
    const entryVersion = versionOfTag(entry.base);
    if (entryVersion === null) malformed.push('`base` is not a `v<major>.<minor>.<patch>` tag');
    else if ((compareVersions(entryVersion, baseVersion) ?? 0) > 0) {
      malformed.push(`\`base\` ${entry.base} is newer than the run's base ${input.baseTag}`);
    }
    if (entry.why.trim() === '') malformed.push('`why` is empty');
    if (entry.upgradeNote.trim() === '') malformed.push('`upgradeNote` is empty');
    if (!LICENSABLE.has(entry.finding)) malformed.push(`\`finding\` ${entry.finding} is not a licensable kind`);
    if (malformed.length > 0) {
      findings.push({ kind: 'contract-break-malformed', subject: id, message: malformed.join('; ') });
      continue;
    }
    if (entry.base !== input.baseTag) {
      spent.push(id);
      if (input.shape === 'release') {
        findings.push({
          kind: 'spent-contract-break',
          subject: id,
          message:
            `was measured against ${entry.base}, which has shipped — the run's base is ${input.baseTag}. The release ` +
            'pull request deletes it.',
        });
      }
      continue;
    }
    live.set(id, entry);
  }

  const used = new Set<string>();
  for (const finding of raw) {
    const entry = live.get(finding.subject);
    if (entry !== undefined && entry.finding === finding.kind) {
      used.add(finding.subject);
      ruled.push(`${finding.subject} (${entry.ruling})`);
      continue;
    }
    findings.push(finding);
  }

  for (const [id, entry] of live) {
    if (!used.has(id)) {
      findings.push({
        kind: 'stale-contract-break',
        subject: id,
        message: `licenses \`${entry.finding}\` against ${entry.base}, and no such finding exists on this id — delete it.`,
      });
      continue;
    }
    const symbol = (baseById.get(id) ?? headById.get(id))?.symbol ?? id;
    for (const [language, page] of [
      ['en', input.upgradeNote?.en ?? null],
      ['pl', input.upgradeNote?.pl ?? null],
    ] as const) {
      const section = page === null ? null : upgradeSection(page, entry.upgradeNote);
      const where = `upgrade notes ${input.upgradeNote?.version ?? '(no page after the base)'} (${language})`;
      if (section === null) {
        findings.push({
          kind: 'contract-break-unannounced',
          subject: id,
          message: `has no \`{#${entry.upgradeNote}}\` heading in the ${where}.`,
        });
      } else if (!section.includes(symbol) || !section.includes(entry.ruling)) {
        findings.push({
          kind: 'contract-break-unannounced',
          subject: id,
          message: `the \`{#${entry.upgradeNote}}\` section of the ${where} does not name \`${symbol}\` and ${entry.ruling}.`,
        });
      }
    }
  }

  return {
    findings,
    headEntries: headEntries.length,
    baseEntries: baseEntries.length,
    deprecatedAtBase: baseEntries.filter((entry) => deprecatedAt(entry)).length,
    removed: removed.sort(),
    changed: [...changed].sort(),
    ruled: ruled.sort(),
    spent: spent.sort(),
    assertions: checks.length,
    extended: extended.sort(),
  };
}

/** The always-printed line (contract §6), zeros included. */
export function contractSurfaceLine(prefix: string, baseTag: string, result: ContractSurfaceResult): string {
  return (
    `${prefix} contract-base=${baseTag} entries=${String(result.headEntries)}/${String(result.baseEntries)} ` +
    `deprecated-at-base=${String(result.deprecatedAtBase)} removed=${String(result.removed.length)} ` +
    `changed=${String(result.changed.length)} extended=${String(result.extended.length)} ` +
    `ruled=${String(result.ruled.length)} ` +
    `spent=${String(result.spent.length)} violations=${String(result.findings.length)}`
  );
}

// --- the git adapter ----------------------------------------------------------

/**
 * The repository-relative paths the population reads: the contracts sources,
 * and each module package's manifest (which says whether it declares `./ports`)
 * and its `src/ports` sources. Whether a module's ports are *published* is
 * decided after extraction, by `lib/port-population.ts`, exactly as at `HEAD`.
 */
export const CONTRACT_SURFACE_PATHS: readonly RegExp[] = [
  /^packages\/contracts\/src\//,
  /^packages\/modules\/[^/]+\/package\.json$/,
  /^packages\/modules\/[^/]+\/src\/ports\//,
];

/** Read one tree of a checkout (or an extracted archive) the way the population reads it. */
export function readContractTree(root: string): ContractTree {
  const files = new Map<string, string>();
  const add = (absolute: string): void => {
    files.set(normalise(relative(root, absolute)), readFileSync(absolute, 'utf8'));
  };
  for (const file of collectPortShapeSources(join(root, 'packages', 'contracts', 'src'))) add(file);
  const modulesDir = join(root, 'packages', 'modules');
  const packageDirs = existsSync(modulesDir)
    ? readdirSync(modulesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(modulesDir, entry.name))
    : [];
  for (const file of portsPopulationOf(packageDirs).files) add(file);
  return { root, files };
}

/** One line of git's answer, or `null` where it refuses. */
function gitLine(repoRoot: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', [...args], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The nearest release tag reachable from `ref`. A pre-release (`v1.2.0-rc.1`) is not a release. */
function nearestReleaseTag(repoRoot: string, ref: string): string | null {
  const tag = gitLine(repoRoot, ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', 'v*-*', ref]);
  return tag !== null && versionOfTag(tag) !== null ? tag : null;
}

/**
 * The ref to compare against: the override if it names a commit, else the
 * nearest release tag reachable from `HEAD`. **An override needs no tag**, so a
 * shallow clone, which has none, can still be given one.
 */
export function resolveReleaseRef(
  repoRoot: string,
  override: string | undefined,
  /** How the caller's refusal names its override flag and what goes uncompared. */
  asked: { readonly flag: string; readonly subject: string },
): { readonly ref: string } | ContractSurfaceRefusal {
  if (override !== undefined) {
    return gitLine(repoRoot, ['rev-parse', '--verify', '--quiet', `${override}^{commit}`]) === null
      ? { reason: `\`${asked.flag} ${override}\` does not resolve to a commit` }
      : { ref: override };
  }
  const tag = nearestReleaseTag(repoRoot, 'HEAD');
  return tag === null
    ? {
        reason:
          `no \`v*\` release tag is reachable from HEAD (a shallow clone has none) and no \`${asked.flag}\` was given — ` +
          `${asked.subject} nothing to be compared against`,
      }
    : { ref: tag };
}

/**
 * The base release: `--contract-base` if given, else the nearest `v*` tag
 * reachable from `HEAD` (`git describe`). Returns the ref to archive and its release tag.
 */
export function resolveContractBase(
  repoRoot: string,
  override: string | undefined,
): { readonly ref: string; readonly tag: string } | ContractSurfaceRefusal {
  const base = resolveReleaseRef(repoRoot, override, {
    flag: '--contract-base',
    subject: 'the contract surface has',
  });
  if ('reason' in base) return base;
  const tag = versionOfTag(base.ref) !== null ? base.ref : nearestReleaseTag(repoRoot, base.ref);
  return tag === null
    ? { reason: `no \`v*\` release tag is reachable from \`--contract-base ${base.ref}\`` }
    : { ref: base.ref, tag };
}

/** `git archive` the base into a temporary directory; the caller removes it. */
export function materialiseContractBase(
  repoRoot: string,
  ref: string,
): { readonly tree: ContractTree; readonly dispose: () => void } | ContractSurfaceRefusal {
  const directory = mkdtempSync(join(tmpdir(), 'contract-surface-base-'));
  const dispose = (): void => rmSync(directory, { recursive: true, force: true });
  try {
    // `git archive` refuses a pathspec that matches nothing, and a tree may have
    // no module package yet; so the paths are listed first and archived by name.
    const listed = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', 'packages/contracts/src', 'packages/modules'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\n')
      .filter((line) => CONTRACT_SURFACE_PATHS.some((pattern) => pattern.test(line)));
    if (listed.length === 0) {
      dispose();
      return { reason: `\`${ref}\` carries no contract source to archive` };
    }
    const archive = execFileSync('git', ['archive', '--format=tar', ref, '--', ...listed], {
      cwd: repoRoot,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    execFileSync('tar', ['-x', '-C', directory], { input: archive, stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (error) {
    dispose();
    return { reason: `\`git archive ${ref}\` failed: ${(error as Error).message.split('\n')[0] ?? ''}` };
  }
  return { tree: readContractTree(directory), dispose };
}

/** The upgrade-note page of the first release after `baseVersion`, both languages. */
export function readUpgradeNotePage(repoRoot: string, baseVersion: string): UpgradeNotePage | null {
  const enDir = join(repoRoot, 'docs', 'docs', 'upgrading-an-instance');
  const plDir = join(
    repoRoot,
    'docs',
    'i18n',
    'pl',
    'docusaurus-plugin-content-docs',
    'current',
    'upgrading-an-instance',
  );
  if (!existsSync(enDir)) return null;
  const next = readdirSync(enDir)
    .map((name) => /^(\d+\.\d+\.\d+)\.md$/.exec(name)?.[1])
    .filter((version): version is string => version !== undefined)
    .filter((version) => (compareVersions(version, baseVersion) ?? 0) > 0)
    .sort((a, b) => compareVersions(a, b) ?? 0)[0];
  if (next === undefined) return null;
  const readOrNull = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  return { version: next, en: readOrNull(join(enDir, `${next}.md`)), pl: readOrNull(join(plDir, `${next}.md`)) };
}
