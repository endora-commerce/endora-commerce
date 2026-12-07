/**
 * CI check — an application's entry points leave the trusted-proxy setting to
 * the platform.
 *
 * `buildServer` reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` itself
 * and trusts no proxy when neither is set. An option passed to it wins over the
 * environment, which is what a test harness needs and what an entry point must
 * not do: the deploy examples set and document the variables, so an entry that
 * passes its own `trustedProxy` — a literal, `0`, its own parse — replaces the
 * operator's setting with one nobody configures, and behind a proxy every
 * request's client is the proxy. Rate limits, sign-in counters and every stored
 * client address then name one address.
 *
 * Two findings, over the files that build a server:
 *
 *   * `trustedProxy` — an object-literal property of that name anywhere in the
 *     file: inside the call, in a spread, or in an options object assembled
 *     before it, because an options object is rarely built where it is passed;
 *   * `trustProxy` — Fastify's own option, which reaches a server the platform's
 *     setting never touches.
 *
 * Static analysis through the TypeScript compiler API, so a mention in a
 * comment or a string is not a finding.
 *
 * ## The population, and its second author
 *
 * The files under a backend member's `src/` (tests excluded); a file is judged
 * only when it calls `buildServer`. The independent derivation is the member's
 * own `package.json`: its `start` and `worker` scripts name the compiled
 * entries (`dist/index.js`, `dist/worker.js`), and each must map to a source
 * the walk read that builds a server. A walk that reached fewer is reading a
 * residue of the population.
 *
 * ## Two hosts
 *
 * `backend/scripts/check-trusted-proxy-entries.ts` runs it over this
 * repository's backend member, and `endora upgrade` runs it over an instance's
 * entries and reports a finding for the operator to remove. A module package
 * composes no server, so `endora check` has no subject for it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import ts from 'typescript';

/** The two property names an entry point may not set. */
export const ENTRY_OWNED_PROPERTIES = ['trustedProxy', 'trustProxy'] as const;
export type EntryOwnedProperty = (typeof ENTRY_OWNED_PROPERTIES)[number];

/** The function whose call makes a file an entry this rule judges. */
const SERVER_BUILDER = 'buildServer';

/** The `package.json` scripts that name a member's entry points. */
export const ENTRY_SCRIPTS = ['start', 'worker'] as const;

export interface TrustedProxyEntryFinding {
  readonly file: string;
  readonly line: number;
  readonly property: EntryOwnedProperty;
}

export interface EntryAnalysis {
  /** How many `buildServer` calls the file makes. Zero means the file is not judged. */
  readonly sites: number;
  readonly findings: readonly TrustedProxyEntryFinding[];
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return null;
}

function isServerBuilderCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === SERVER_BUILDER;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === SERVER_BUILDER;
  return false;
}

/** The analysis over one source text. */
export function analyzeEntrySource(source: string, file: string): EntryAnalysis {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let sites = 0;
  const candidates: TrustedProxyEntryFinding[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isServerBuilderCall(node)) sites += 1;
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = propertyName(node.name);
      if (name !== null && (ENTRY_OWNED_PROPERTIES as readonly string[]).includes(name)) {
        candidates.push({
          file,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          property: name as EntryOwnedProperty,
        });
      }
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);

  return { sites, findings: sites === 0 ? [] : candidates };
}

/** The entry sources a member's scripts name, relative to its `src/`, in script order. */
export function declaredEntries(manifest: { readonly scripts?: Readonly<Record<string, string>> }): string[] {
  const entries: string[] = [];
  for (const name of ENTRY_SCRIPTS) {
    const command = manifest.scripts?.[name];
    if (command === undefined) continue;
    const compiled = /(?:^|\s)(?:\.\/)?dist\/(\S+)\.js(?:\s|$)/.exec(command);
    if (compiled !== null) entries.push(`${compiled[1]!}.ts`);
  }
  return entries;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue;
      walk(full, out);
    } else if (/\.(ts|mts|cts)$/.test(name) && !/\.d\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

export interface EntriesResult {
  /** Files the walk opened. */
  readonly files: number;
  /** `buildServer` calls across them. */
  readonly sites: number;
  /** Entries the member's scripts name. */
  readonly expected: number;
  /** Of those, the ones the walk read and found building a server. */
  readonly covered: number;
  /** The named entries the walk did not cover, `src/`-relative. */
  readonly uncovered: readonly string[];
  readonly findings: readonly TrustedProxyEntryFinding[];
}

/** The rule over one backend member directory — its `package.json` and `src/`. */
export function analyzeEntries(memberDir: string): EntriesResult {
  const srcDir = join(memberDir, 'src');
  const manifestPath = join(memberDir, 'package.json');
  const manifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { scripts?: Record<string, string> })
    : {};
  const files = walk(srcDir);
  let sites = 0;
  const building = new Set<string>();
  const findings: TrustedProxyEntryFinding[] = [];
  for (const file of files) {
    const analysis = analyzeEntrySource(readFileSync(file, 'utf8'), file);
    sites += analysis.sites;
    if (analysis.sites > 0) building.add(relative(srcDir, file).split(sep).join('/'));
    findings.push(...analysis.findings);
  }
  const declared = declaredEntries(manifest);
  const uncovered = declared.filter((entry) => !building.has(entry));
  return {
    files: files.length,
    sites,
    expected: declared.length,
    covered: declared.length - uncovered.length,
    uncovered,
    findings,
  };
}

/** The sentence an operator reads for a finding. */
export function remedyFor(finding: TrustedProxyEntryFinding): string {
  return finding.property === 'trustedProxy'
    ? 'remove the `trustedProxy` option: the platform reads TRUSTED_PROXY_HOPS / TRUSTED_PROXY_ADDRESSES ' +
        'when it builds the server, and a value passed here replaces what the environment says'
    : 'remove `trustProxy` and build the server with `buildServer`, which reads TRUSTED_PROXY_HOPS / ' +
        'TRUSTED_PROXY_ADDRESSES — a Fastify option set here is a server the setting never reaches';
}
