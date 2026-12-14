import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Static inventory of the permission codes the backend actually enforces.
 *
 * It exists so `/admin-roles` can never advertise less than the server checks:
 * a code enforced at a gate but absent from the assignable catalogue is a screen
 * only a `'*'` role can open, and nothing else in the tree notices.
 *
 * The scanner therefore has to read the gate call in **every shape the tree
 * writes it**, not the one shape it was first written against. It previously
 * required an optional-call dot before the argument list, so a plain
 * `requireAdmin('code')` — nearly the whole tree — was invisible to it, and it
 * read clean while modules gated screens on codes no role could hold. The shapes are
 * enumerated on `collectFromSource` and each is covered by a fixture in
 * `test/unit/admin_roles/permission-inventory-scanner.test.ts`; an argument the
 * scanner cannot resolve is reported as `unresolved` rather than dropped,
 * because a silently dropped gate is exactly the failure this file guards.
 */

/**
 * `packages/contracts/src` — permission maps shared across modules live here.
 *
 * Resolved through the package's own `package.json`, never by climbing out of
 * this file's directory (D-100). The climb worked while this module lived at
 * `backend/src/modules/admin_roles/` and answered a *different* directory the
 * day it became a package — silently, because every path it produced still
 * existed. `createRequire` asks the resolver the question the manifest already
 * answers, and this module declares `@endora-commerce/contracts` as a peer.
 */
const CONTRACTS_SRC = ((): string => {
  // Its entry point, then up to the directory that owns the manifest. Asking
  // for `./package.json` directly is not available: that package's `exports`
  // map answers a wildcard and resolves the request to `dist/package.json.js`.
  let dir = dirname(createRequire(import.meta.url).resolve('@endora-commerce/contracts'));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return join(dir, 'src');
    const parent = dirname(dir);
    if (parent === dir) return '';
    dir = parent;
  }
})();

/** How a gate site resolves to a permission code. */
export type GateResolution =
  /** The argument resolved to one or more literal permission codes. */
  | 'code'
  /** `requireAdmin()` — any authenticated admin, no code to check. */
  | 'authenticated-admin'
  /**
   * The argument is a value bound at runtime — a guard implementation consuming
   * its own parameter, a delegating re-registration forwarding one, or a
   * registry entry supplying a code its contributing module writes elsewhere.
   * There is no literal to check here; the literal is checked where it is
   * written, which is a site this scan also reads.
   */
  | 'runtime-value'
  /** An argument the scanner could not resolve — reported, never dropped. */
  | 'unresolved';

/**
 * What a gate site decides.
 *
 * - `enforcement` — the server refuses a request without the code (a
 *   `requireAdmin*` guard, a capability check in a service), or an Admin UI
 *   declaration that decides whether a whole route renders. This is the site
 *   D-173's foreign-gate sweep judges.
 * - `admin-control` — an Admin UI permission check (`hasPermission`,
 *   `hasAnyPermission`) in an admin layer, which decides whether a **control**
 *   is shown: a button, a tile, a nav entry (issue #1105). The inventory's
 *   grantability checks still read its codes; the sweep reports a foreign code
 *   here as `admin-ui-control` rather than judging it.
 */
export type GateSurface = 'enforcement' | 'admin-control';

export interface EnforcedGateSite {
  /** Path relative to `backend/src`, for a failure message that can be acted on. */
  readonly file: string;
  /** The module directory owning the file, or `null` outside a module tree. */
  readonly moduleId: string | null;
  /** The raw argument text, normalised to a single line. */
  readonly expression: string;
  readonly resolution: GateResolution;
  /** Codes this site enforces; empty unless `resolution === 'code'`. */
  readonly codes: readonly string[];
  readonly surface: GateSurface;
}

export interface PermissionScanResult {
  readonly codes: Set<string>;
  readonly sites: readonly EnforcedGateSite[];
  readonly unresolved: readonly EnforcedGateSite[];
  readonly runtimeValue: readonly EnforcedGateSite[];
  readonly authenticatedAdminOnly: readonly EnforcedGateSite[];
}

/**
 * One directory the scan walks.
 *
 * `moduleId` is set when the directory **is** one module's — a module that has
 * become a workspace package (feature 080, T040b). Its internal layout is its
 * own, so `src/backend/routes.admin.ts` carries no `modules/<id>/` segment for
 * {@link moduleIdFor} to read, and the id comes off the declaration that put the
 * root in the list (D-142) rather than off the path.
 */
export interface PermissionScanRoot {
  readonly dir: string;
  /**
   * The module the directory is, or `null` for a **host** root — one no module
   * owns, such as the admin shell (issue #1106). A host root's sites are
   * attributed to no module, which is how the foreign-gate sweep reads a
   * host-owned file.
   */
  readonly moduleId?: string | null;
  /**
   * The whole root is an Admin UI layer (the admin shell, issue #1106). Its UI
   * permission checks are `admin-control` sites wherever the file sits, and its
   * `requiredPermission:` data is read — see {@link collectRequiredPermissionData}.
   */
  readonly adminLayer?: boolean;
}

/**
 * The roots a bare-core build enforces gates in, plus the active deployment's
 * overlay modules (feature 057 — an overlay module is an ordinary lifecycle
 * participant, so its gates count for that deployment and for no other).
 *
 * `src/apps` is skipped during the walk rather than excluded by name: a
 * deployment that is not the selected one is not part of this build, and its
 * permissions are not assignable here.
 *
 * **A module that is a workspace package is not here, and is the caller's to
 * supply.** This scanner has no runtime caller — its two callers are
 * `test/contract/admin_users/permission-inventory.test.ts` and the scanner's own
 * unit test — and the module layout is derived by `scripts/lib/module-roots.ts`,
 * which a module may not import (`check:module-boundary`, and it is right to
 * refuse: this file belongs to `admin_roles`). So the root list is an input, and
 * the caller that already resolves the layout passes it. Leaving a packaged
 * module out silently reports its codes as *"grantable but enforced by no
 * gate"* — a checkbox `/admin-roles` says grants nothing while the gate is
 * there — which is what the contract test caught the day `blog` moved.
 *
 * **The overlay root is an input for the same reason** (feature 080, T051). It
 * used to be computed here, from `overlay/overlay-roots.js` — a file
 * `contracts/host-package.md` §1.4l classifies **A**, because `overlay/*` is
 * how the platform *discovers* overlays and a module reading it as an installed
 * package would be an artefact enumerating its own siblings (O3's cycle). The
 * answer is the same one this paragraph already gives for a packaged module:
 * the caller resolves the layout, and there is no runtime caller to inconvenience.
 * `null` means a bare-core build, which is what a deployment-less environment
 * has always produced.
 */
export function defaultScanRoots(
  applicationSourceRoot: string,
  overlayModulesRoot: string | null,
): string[] {
  return overlayModulesRoot === null
    ? [applicationSourceRoot]
    : [applicationSourceRoot, overlayModulesRoot];
}

/**
 * Distinct permission codes referenced by an enforcement site under the scan
 * roots. Kept for callers that only need the set (SC-001).
 */
export function scanEnforcedPermissionCodes(
  roots: readonly (string | PermissionScanRoot)[],
): Set<string> {
  return scanEnforcedPermissionGates(roots).codes;
}

/**
 * Every enforcement site under `roots`, classified.
 *
 * `roots` is required. It used to default to `defaultScanRoots()`, which
 * resolved the active deployment for itself; that resolution is the caller's
 * now (see {@link defaultScanRoots}), and a default of "bare core" would be a
 * scan that silently covered less than it was asked for.
 *
 * Each site's `file` is reported relative to the **first bare-string root**,
 * which is the application's own source root by construction of
 * {@link defaultScanRoots} — a module package is passed as an object carrying
 * its `moduleId`. It used to be relative to a `backend/src` this file computed
 * by climbing out of its own directory, which answered a different directory
 * the day `admin_roles` became a package (feature 080, T040b).
 */
export function scanEnforcedPermissionGates(
  roots: readonly (string | PermissionScanRoot)[],
): PermissionScanResult {
  const sites: EnforcedGateSite[] = [];
  const seen = new Set<string>();
  const resolver = new ConstantResolver();
  const base = roots.find((entry): entry is string => typeof entry === 'string') ?? '';
  for (const entry of roots) {
    const root = typeof entry === 'string' ? { dir: entry } : entry;
    for (const file of walkSources(root.dir, seen)) {
      collectFromFile(file, root, base, resolver, sites);
    }
  }
  const codes = new Set<string>();
  for (const site of sites) for (const code of site.codes) codes.add(code);
  return {
    codes,
    sites,
    unresolved: sites.filter((s) => s.resolution === 'unresolved'),
    runtimeValue: sites.filter((s) => s.resolution === 'runtime-value'),
    authenticatedAdminOnly: sites.filter((s) => s.resolution === 'authenticated-admin'),
  };
}

function* walkSources(dir: string, seen: Set<string>): Generator<string> {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // `apps` is reached through `defaultScanRoots`, and only for the selected
      // deployment; `node_modules` is never ours. `dist` is a module package's
      // build output — the same gates a second time, compiled, which would
      // double every site and attribute half of them to a path nobody edits.
      if (entry.name === 'node_modules' || entry.name === 'apps' || entry.name === 'dist') {
        continue;
      }
      yield* walkSources(path, seen);
      continue;
    }
    // `.tsx` since issue #1105: the Admin UI writes most of its gates —
    // `hasPermission('x')`, `hasAnyPermission([...])` — in component files, and
    // a code enforced only there read as enforced by no gate at all.
    if (!entry.isFile() || !/\.(tsx?|js)$/.test(entry.name)) continue;
    // **A test is not an enforcement site, and this exclusion had no subject
    // until feature 106.** Every test used to live under `backend/test`, which
    // no scan root reaches, so the walk could not meet one; 106 moved the
    // co-located tests *into* `packages/modules/<id>/src/`, and this scanner's
    // own unit test — whose fixtures are deliberately fake codes and
    // deliberately unreadable gate arguments — moved with them. Its fixtures
    // were then read as real gates: 18 codes reported *"enforced but not
    // grantable"* and 2 as unresolvable, red on `master`. A gate written in a
    // test guards nothing an operator can reach, so the population is source
    // and never a test, whichever directory the test now sits in. The predicate
    // is the suffix and not the substring: a module legitimately named for test
    // infrastructure keeps its gates.
    if (/\.(test|spec)\.(tsx?|js)$/.test(entry.name)) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    yield path;
  }
}

/** The module directory owning `file`, for attribution in failure messages. */
function moduleIdFor(file: string, root: PermissionScanRoot): string | null {
  // A root that names its module **is** that module's directory, whatever it
  // keeps inside it.
  if (root.moduleId !== undefined) return root.moduleId;
  const rel = relative(root.dir, file);
  const segments = rel.split(/[\\/]/);
  if (segments[0] === 'modules') return segments[1] ?? null;
  // An overlay root IS the modules root, so the first segment is the module id.
  return segments.length > 1 ? (segments[0] ?? null) : null;
}

function collectFromFile(
  file: string,
  root: PermissionScanRoot,
  base: string,
  resolver: ConstantResolver,
  out: EnforcedGateSite[],
): void {
  const source = resolver.sourceOf(file);
  if (source === null) return;
  // An Admin UI layer: the whole of a root marked `adminLayer` (the shell,
  // issue #1106), or a module's `admin/` directory (issue #1123). Both write
  // `requiredPermission` as data, so both have it read.
  const inAdminLayer =
    root.adminLayer === true ||
    relative(root.dir, file).split(/[\\/]/).slice(0, -1).includes('admin');
  // Each reader runs only on a file that names what it reads: most admin files
  // carry `requiredPermission` data and no gate call, or the reverse.
  const readsCalls = /requireAdmin|hasPermission|hasAnyPermission/.test(source);
  const readsData = inAdminLayer && /\brequiredPermission\b/.test(source);
  // The backend's declarations the platform enforces (issue #2112). Never in
  // an Admin UI layer: a slot contribution's `readPermission` and
  // `writePermission` there are deprecated and ignored.
  const readsDeclarations = !inAdminLayer && /\b(?:readPermission|writePermissions?)\s*:/.test(source);
  if (!readsCalls && !readsData && !readsDeclarations) return;
  const moduleId = moduleIdFor(file, root);
  const relFile = relative(base, file);
  if (readsDeclarations) {
    for (const site of collectDeclaredPermissions(source, file, resolver)) {
      out.push({ ...site, file: relFile, moduleId, surface: 'enforcement' });
    }
  }
  if (readsCalls) {
    for (const { uiCheck, ...site } of collectFromSource(source, file, resolver)) {
      out.push({
        ...site,
        file: relFile,
        moduleId,
        surface: uiCheck && inAdminLayer ? 'admin-control' : 'enforcement',
      });
    }
  }
  if (!readsData) return;
  for (const { routeElement, ...site } of collectRequiredPermissionData(source, file, resolver)) {
    out.push({
      ...site,
      file: relFile,
      moduleId,
      surface: routeElement ? 'enforcement' : 'admin-control',
    });
  }
}

/**
 * `requiredPermission:` written as **data** in an Admin UI layer — the shell's
 * nav entries and dashboard tiles (issue #1106), and a module's nav entries,
 * routes, zones, tabs and `isVisible({ … })` checks under its `admin/`
 * directory (issue #1123). Each declaration is one site:
 *
 * - a string literal, or a constant resolving to one (module-local, imported,
 *   or a member of a flat permission map), is one code;
 * - an array is one any-of site carrying every member, as
 *   `hasAnyPermission([...])` is read, so the foreign-gate sweep judges the
 *   members as alternatives of one another (`sufficient-alternative`). A member
 *   may be a literal, a constant, or a spread of a constant array
 *   (`[...READ_PERMISSION]`), which contributes that array's members; an
 *   identifier naming a constant array is read the same way;
 * - a member read rooted in a runtime binding
 *   (`{ requiredPermission: item.requiredPermission }`) is a declaration
 *   forwarded from where it is written — a `runtime-value`;
 * - a type annotation (`requiredPermission: PermissionRequirement | undefined`)
 *   declares nothing and is not a site.
 *
 * Anything else — including an array with one member the scanner cannot read —
 * is reported `unresolved` rather than dropped or read partially.
 *
 * An entry or a tile decides whether a **control** is shown. An object that
 * also carries `element:` (the shell's route table) or `component:` (a module's
 * route contribution) decides whether a route renders, and stays an
 * `enforcement` site the sweep judges as before. `path:` alone is not that
 * marker: the dashboard's KPI tiles carry the API path they read their figure
 * from.
 */
function* collectRequiredPermissionData(
  source: string,
  file: string,
  resolver: ConstantResolver,
): Generator<Omit<EnforcedGateSite, 'file' | 'moduleId' | 'surface'> & { routeElement: boolean }> {
  const re = /\brequiredPermission\s*:\s*/g;
  // Both are whole-file passes, so each is computed once per file, and only
  // when a value needs it.
  let bound: Set<string> | null = null;
  let types: Set<string> | null = null;
  const context = {
    isBound: (name: string): boolean => (bound ??= collectRuntimeBindings(source)).has(name),
    isType: (name: string): boolean => (types ??= collectTypeNames(source)).has(name),
  };
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const value = readValue(source, re.lastIndex).trim();
    if (value === '') continue;
    const read = readRequirement(value, file, resolver, context);
    if (read === null) continue;
    const expression = value.replace(/\s+/g, ' ');
    const routeElement = /\b(?:element|component)\s*:/.test(enclosingObject(source, m.index));
    yield { expression, ...read, routeElement };
  }
}

/**
 * Permission codes a backend file **declares** for the platform to enforce
 * (issue #2112), each one `enforcement` site:
 *
 * - `readPermission:` in a `defineColumnExtension({ … })` or an
 *   `entityExtensionLoaders([{ … }])` entry — the platform omits the module's
 *   `?extensions=` key for an admin without it;
 * - every value of `writePermissions: { key: code }` in a `fieldSlotHook({ … })`
 *   — a slot write without the code is `403 FIELD_WRITE_FORBIDDEN`;
 * - `writePermission:` in an element of a manifest's `formOverrides: [ … ]` —
 *   a field override, whose write the field-rule check refuses without it;
 * - `readPermission:` and `writePermission:` on a setting in a
 *   `defineModuleSettingsManifest({ … })` call — the generic Settings routes
 *   ask for them on top of `settings:read` / `settings:write`.
 *
 * The property names alone are not enough: an Admin UI permission map, a type
 * annotation or a forwarded copy carries them too and enforces nothing, so a
 * site is read only in the call or object shape above, and only outside an
 * Admin UI layer (see `collectFromFile`). A value is read as a
 * `requiredPermission` value is — a literal, a constant, a map member — and one
 * the scanner cannot read is `unresolved`, never dropped.
 */
function* collectDeclaredPermissions(
  source: string,
  file: string,
  resolver: ConstantResolver,
): Generator<Omit<EnforcedGateSite, 'file' | 'moduleId' | 'surface'>> {
  let bound: Set<string> | null = null;
  let types: Set<string> | null = null;
  const context: ValueContext = {
    isBound: (name) => (bound ??= collectRuntimeBindings(source)).has(name),
    isType: (name) => (types ??= collectTypeNames(source)).has(name),
  };
  const site = (value: string): Omit<EnforcedGateSite, 'file' | 'moduleId' | 'surface'> | null => {
    const read = readRequirement(value, file, resolver, context);
    return read === null ? null : { expression: value.replace(/\s+/g, ' '), ...read };
  };
  const re = /\b(readPermission|writePermissions|writePermission)\s*:\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const value = readValue(source, re.lastIndex).trim();
    if (value === '') continue;
    const property = m[1];
    if (property !== 'writePermissions' && enclosingCallee(source, m.index) === 'defineModuleSettingsManifest') {
      const read = site(value);
      if (read !== null) yield read;
    } else if (property === 'readPermission') {
      const callee = enclosingCallee(source, m.index);
      if (callee !== 'defineColumnExtension' && callee !== 'entityExtensionLoaders') continue;
      const read = site(value);
      if (read !== null) yield read;
    } else if (property === 'writePermissions') {
      if (enclosingCallee(source, m.index) !== 'fieldSlotHook' || !value.startsWith('{')) continue;
      for (const entry of splitArguments(readBalanced(value, 0))) {
        const member = /^\s*(?:[A-Za-z_$][\w$]*|(['"])[^'"]*\1)\s*:\s*([\s\S]*)$/.exec(entry);
        const memberValue = member?.[2]?.trim() ?? entry.trim();
        if (memberValue === '') continue;
        const read = site(memberValue);
        if (read !== null) yield read;
      }
    } else if (isFormOverride(source, m.index)) {
      const read = site(value);
      if (read !== null) yield read;
    }
  }
}

/**
 * Whether the property at `index` sits directly in an element of a manifest's
 * `formOverrides: [ … ]` — an object literal carrying `target:`, in the array
 * literal that is that property's value.
 */
function isFormOverride(source: string, index: number): boolean {
  const object = enclosingOpener(source, index);
  if (object === -1 || source[object] !== '{') return false;
  if (!/\btarget\s*:/.test(readBalanced(source, object))) return false;
  const array = enclosingOpener(source, object);
  if (array === -1 || source[array] !== '[') return false;
  return /\bformOverrides\s*:\s*$/.test(source.slice(Math.max(0, array - 40), array));
}

/** Index of the innermost unmatched `(`, `[` or `{` before `index`, or `-1`. */
function enclosingOpener(source: string, index: number): number {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const c = source[i];
    if (c === ')' || c === ']' || c === '}') depth += 1;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/**
 * The name of the innermost call whose argument list encloses `index` —
 * `fieldSlotHook` for a property inside `fieldSlotHook({ … })`, through any
 * number of object and array literals — or `null` when no call does.
 */
function enclosingCallee(source: string, index: number): string | null {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const c = source[i];
    if (c === ')') depth += 1;
    else if (c === '(') {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      return /([A-Za-z_$][\w$]*)\s*(?:\?\.)?\s*$/.exec(source.slice(Math.max(0, i - 80), i))?.[1] ?? null;
    }
  }
  return null;
}

type RequirementRead = Pick<EnforcedGateSite, 'resolution' | 'codes'>;

interface ValueContext {
  isBound(name: string): boolean;
  isType(name: string): boolean;
}

const UNRESOLVED: RequirementRead = { resolution: 'unresolved', codes: [] };

/**
 * What one `requiredPermission` value declares — see
 * {@link collectRequiredPermissionData}. `null` for a type annotation.
 */
function readRequirement(
  value: string,
  file: string,
  resolver: ConstantResolver,
  context: ValueContext,
): RequirementRead | null {
  if (value.startsWith('[')) {
    // Read up to the literal's own closing bracket, like a call's array
    // argument: `as const` or a narrowing after it is not a member.
    const codes: string[] = [];
    for (const part of splitArguments(readBalanced(value, 0))) {
      const element = part.trim();
      if (element === '') continue;
      const spread = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/.exec(element);
      const members = spread?.[1]
        ? resolver.lookupArray(file, spread[1])
        : readScalar(element, file, resolver);
      if (members === null) return UNRESOLVED;
      codes.push(...members);
    }
    return codes.length > 0 ? { resolution: 'code', codes } : UNRESOLVED;
  }
  const scalar = readScalar(value, file, resolver);
  if (scalar !== null) return { resolution: 'code', codes: scalar };
  const identifier = /^[A-Za-z_$][\w$]*$/.test(value) ? value : null;
  if (identifier !== null) {
    const members = resolver.lookupArray(file, identifier);
    if (members !== null && members.length > 0) return { resolution: 'code', codes: members };
  }
  const leading = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)/.exec(value)?.[1] ?? null;
  if (leading !== null && context.isType(leading)) return null;
  const member = /^([A-Za-z_$][\w$]*)\.[A-Za-z_$][\w$]*$/.exec(value);
  const rootName = identifier ?? member?.[1] ?? null;
  if (rootName !== null && context.isBound(rootName)) return { resolution: 'runtime-value', codes: [] };
  return UNRESOLVED;
}

/** A string literal, a constant or a permission-map member as one code, else `null`. */
function readScalar(value: string, file: string, resolver: ConstantResolver): string[] | null {
  const literal = /^(['"])([^'"]*)\1$/.exec(value);
  if (literal) return literal[2] ? [literal[2]] : null;
  if (/^[A-Za-z_$][\w$]*$/.test(value)) {
    const code = resolver.lookup(file, value, null);
    return code !== null && code !== '' ? [code] : null;
  }
  const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(value);
  if (member?.[1] && member[2]) {
    const code = resolver.lookup(file, member[1], member[2]);
    return code !== null && code !== '' ? [code] : null;
  }
  return null;
}

/**
 * The text of a property value starting at `start`: up to the first `,`, `;`,
 * newline or closing bracket at its own depth, brackets and quotes respected.
 * Linear in the value's length.
 */
function readValue(source: string, start: number): string {
  let depth = 0;
  let i = start;
  for (; i < source.length; i += 1) {
    const c = source[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (c === "'" || c === '"' || c === '`') i = skipString(source, i);
    else if (depth === 0 && (c === ',' || c === ';' || c === '\n')) break;
  }
  return source.slice(start, i);
}

/**
 * Names the file declares or imports as a type, plus the primitive type
 * keywords — what a type annotation's value starts with. One pass per file.
 */
function collectTypeNames(source: string): Set<string> {
  const names = new Set<string>([
    'string',
    'number',
    'boolean',
    'unknown',
    'any',
    'undefined',
    'null',
    'never',
    'readonly',
  ]);
  let m: RegExpExecArray | null;
  const declared = /\b(?:type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = declared.exec(source)) !== null) if (m[1]) names.add(m[1]);
  const typeImport = /\bimport\s+type\s*\{([^}]*)\}/g;
  while ((m = typeImport.exec(source)) !== null) {
    for (const part of (m[1] ?? '').split(',')) {
      const named = /([A-Za-z_$][\w$]*)\s*$/.exec(part.trim());
      if (named?.[1]) names.add(named[1]);
    }
  }
  return names;
}

/** The body of the innermost object literal enclosing `index`, or `''`. */
function enclosingObject(source: string, index: number): string {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const c = source[i];
    if (c === '}') depth += 1;
    else if (c === '{') {
      if (depth === 0) return readBalanced(source, i);
      depth -= 1;
    }
  }
  return '';
}

/** A site before attribution; `uiCheck` marks the Admin UI's own permission checks. */
type PartialSite = Omit<EnforcedGateSite, 'file' | 'moduleId' | 'surface'> & {
  readonly uiCheck: boolean;
};

/**
 * The enforcement shapes this recognises, all of them present in the tree:
 *
 * - `requireAdmin('code')`, and the same call reached through a dependency bag
 *   or a container cradle (`deps.requireAdmin(…)`, `cradle().requireAdmin(…)`);
 * - the optional-call form `requireAdmin?.('code')`;
 * - `requireAdminAny(['a', 'b'])` in either of the above positions;
 * - a constant argument, resolved module-locally, through a relative import, or
 *   through `@endora-commerce/contracts`, including a member read of a permission map;
 * - `permissionService.hasPermission(actor, 'code')` — the capability check a
 *   service uses where there is no route to hang a `preHandler` on;
 * - `hasAnyPermission(['a', 'b'])` — the Admin UI's any-of (issue #458), read
 *   like `requireAdminAny`: **one** site carrying every member, so the
 *   foreign-gate sweep judges the members as alternatives of one another. It
 *   replaced `codes.some((code) => hasPermission(code))`, which this scanner
 *   could only call a `runtime-value` and never judged.
 *
 * An array argument is read from its **leading array literal** and nothing
 * after it. A narrowing applied to the literal at runtime —
 * `hasAnyPermission(['a', 'b'].filter(inScope))` — therefore reads as the
 * widest set the gate can ask for: every member is still checked for
 * grantability, and a string inside the narrowing is not a member.
 *
 * Comments and regular-expression literals are blanked first: a doc comment
 * quoting a gate is not a gate, several files quote one, and this file's own
 * matcher would otherwise read itself as a call site.
 */
function* collectFromSource(
  source: string,
  file: string,
  resolver: ConstantResolver,
): Generator<PartialSite> {
  const bound = collectRuntimeBindings(source);

  const callRe =
    /(?:[\w$]+\s*\??\.\s*)*(requireAdmin(?:Any)?|hasAnyPermission|hasPermission)\s*(?:\?\.)?\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(source)) !== null) {
    const callee = m[1] ?? '';
    // `hasPermission(actor, 'code')` on a service is a server check; the
    // one-argument UI form is told apart by where the file sits.
    const uiCheck = callee === 'hasPermission' || callee === 'hasAnyPermission';
    const open = source.indexOf('(', m.index + m[0].length - 1);
    if (open === -1) continue;
    const args = readBalanced(source, open);
    // A parameter list, not an argument list: the guard's own signature in an
    // interface or an implementation. Nothing is enforced by a declaration.
    if (PARAMETER_LIST_RE.test(args)) continue;
    // `hasPermission(actor, 'code')` puts the code second; the guards put it first.
    const argument = (callee === 'hasPermission' ? lastArgument(args) : firstArgument(args)).trim();
    const expression = argument.replace(/\s+/g, ' ');

    if (argument === '') {
      if (callee === 'hasPermission' || callee === 'hasAnyPermission') continue;
      yield { expression: '', resolution: 'authenticated-admin', codes: [], uiCheck };
      continue;
    }

    // `permission ?? ''` is the same runtime value with a default.
    const normalised = argument.replace(/\s*\?\?\s*(['"]).*?\1\s*$/, '').trim();

    if (/^['"[]/.test(normalised)) {
      // An array is read up to its own closing bracket — see the note above.
      const literal = normalised.startsWith('[') ? readBalanced(normalised, 0) : normalised;
      const codes = [...literal.matchAll(/(['"])([^'"]*)\1/g)]
        .map((lit) => lit[2] ?? '')
        .filter((code) => code.length > 0);
      yield codes.length > 0
        ? { expression, resolution: 'code', codes, uiCheck }
        : { expression, resolution: 'unresolved', codes: [], uiCheck };
      continue;
    }

    // `OWNER[kind].readPermission` — a module-local map keyed at runtime. It is
    // read as the widest set, like a narrowed any-of: one site per value the
    // map holds for that property, each a single code, because the gate asks
    // for the code of one entry and never for any of them (issue #1105).
    const lookup = /^([A-Za-z_$][\w$]*)\s*\[[^\]]+\]\s*\.\s*([A-Za-z_$][\w$]*)$/.exec(normalised);
    if (lookup?.[1] && lookup[2]) {
      const values = mapPropertyValues(source, lookup[1], lookup[2]);
      if (values.length > 0) {
        for (const code of values) yield { expression, resolution: 'code', codes: [code], uiCheck };
        continue;
      }
    }

    // Resolve before classifying: a constant that happens to share a name with
    // a parameter somewhere in the file is still a constant.
    const identifier = /^[A-Za-z_$][\w$]*$/.test(normalised) ? normalised : null;
    const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(normalised);
    const value = identifier
      ? resolver.lookup(file, identifier, null)
      : member?.[1] && member[2]
        ? resolver.lookup(file, member[1], member[2])
        : null;
    if (value !== null) {
      yield { expression, resolution: 'code', codes: [value], uiCheck };
      continue;
    }

    const rootName = identifier ?? member?.[1] ?? null;
    yield rootName !== null && bound.has(rootName)
      ? { expression, resolution: 'runtime-value', codes: [], uiCheck }
      : { expression, resolution: 'unresolved', codes: [], uiCheck };
  }
}

/**
 * Every string literal `name`'s object initialiser holds under `property`, in
 * source order and distinct — `{ a: { p: 'x' }, b: { p: 'y' } }` answers
 * `['x', 'y']`. Empty when the file declares no such object.
 */
function mapPropertyValues(source: string, name: string, property: string): string[] {
  const declaration = new RegExp(`(?:const|let)\\s+${name.replace(/\$/g, '\\$')}\\b[^=]*=\\s*\\{`).exec(source);
  if (!declaration) return [];
  const body = readBalanced(source, declaration.index + declaration[0].length - 1);
  const values: string[] = [];
  const re = new RegExp(`\\b${property}\\s*:\\s*(['"])([^'"]*)\\1`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m[2] && !values.includes(m[2])) values.push(m[2]);
  }
  return values;
}

/** A leading `name:` or `name?:` marks a parameter list rather than arguments. */
const PARAMETER_LIST_RE = /^\s*(?:readonly\s+)?[A-Za-z_$][\w$]*\s*\??\s*:/;

/**
 * Identifiers the file binds to a value only known at runtime: function and
 * arrow parameters, `for (const x of …)` loop variables, and a `const` whose
 * initialiser is not a string literal (a registry lookup, say). An argument
 * rooted in one of these carries no literal to check; the literal — if there is
 * one — is written at the caller or the contributor, a site this scan reads
 * separately. Resolution is attempted first, so a genuine constant that shares
 * a name with a binding is still read as a constant.
 */
function collectRuntimeBindings(source: string): Set<string> {
  const bound = new Set<string>();
  let m: RegExpExecArray | null;

  const computedBindingRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=;]+)?=\s*(?!['"])/g;
  while ((m = computedBindingRe.exec(source)) !== null) {
    if (m[1]) bound.add(m[1]);
  }

  const typedParamRe = /[(,]\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*:/g;
  while ((m = typedParamRe.exec(source)) !== null) {
    if (m[1]) bound.add(m[1]);
  }

  const arrowHeadRe = /\(([^()]*)\)\s*=>/g;
  while ((m = arrowHeadRe.exec(source)) !== null) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(part);
      if (name?.[1]) bound.add(name[1]);
    }
  }

  const loopBindingRe = /for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\b/g;
  while ((m = loopBindingRe.exec(source)) !== null) {
    if (m[1]) bound.add(m[1]);
  }

  return bound;
}

/** Text between `openIndex`'s bracket and its match, quotes respected. */
function readBalanced(source: string, openIndex: number): string {
  let depth = 0;
  let i = openIndex;
  for (; i < source.length; i += 1) {
    const c = source[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
      if (depth === 0) break;
    } else if (c === "'" || c === '"' || c === '`') {
      i = skipString(source, i);
    }
  }
  return source.slice(openIndex + 1, i);
}

/** Split on top-level commas only — an array or object argument keeps its own. */
function splitArguments(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i += 1) {
    const c = args[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (c === "'" || c === '"' || c === '`') i = skipString(args, i);
    else if (c === ',' && depth === 0) {
      parts.push(args.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(args.slice(start));
  return parts;
}

function firstArgument(args: string): string {
  return splitArguments(args)[0] ?? '';
}

function lastArgument(args: string): string {
  const parts = splitArguments(args);
  return parts[parts.length - 1] ?? '';
}

/** Index of the closing quote of the string starting at `i`. */
function skipString(source: string, i: number): number {
  const quote = source[i];
  let j = i + 1;
  while (j < source.length) {
    if (source[j] === '\\') {
      j += 2;
      continue;
    }
    if (source[j] === quote) return j;
    j += 1;
  }
  return j;
}

interface FileFacts {
  readonly source: string;
  readonly scalars: Map<string, string>;
  readonly objects: Map<string, Map<string, string>>;
  readonly imports: Map<string, { exportedAs: string; specifier: string }>;
  /** Constant string arrays, read on first use — see {@link collectArrays}. */
  arrays?: Map<string, readonly string[] | null>;
}

/**
 * Resolves a constant argument to its literal, following at most a few hops:
 * module-local, a relative import, or `@endora-commerce/contracts`. Deeper indirection has
 * never appeared, and pretending to resolve it would hide the same gate the
 * `unresolved` bucket is there to surface.
 *
 * Exported for `scripts/check-action-route-permissions.ts` (issue #232), which
 * asks the third direction — is an action's `requiredPermission` the code
 * enforced on **its own** target route — and needs the same argument shapes read
 * the same way. A second resolver would answer the same question differently the
 * first time either of them learned a shape.
 */
export class ConstantResolver {
  readonly #facts = new Map<string, FileFacts | null>();
  #contractsFiles: string[] | null = null;

  sourceOf(file: string): string | null {
    return this.#factsFor(file)?.source ?? null;
  }

  lookup(file: string, name: string, property: string | null, depth = 0): string | null {
    if (depth > 4) return null;
    const facts = this.#factsFor(file);
    if (!facts) return null;

    if (property === null) {
      const scalar = facts.scalars.get(name);
      if (scalar !== undefined) return scalar;
    } else {
      const value = facts.objects.get(name)?.get(property);
      if (value !== undefined) return value;
    }

    const imported = facts.imports.get(name);
    if (!imported) return null;
    for (const target of this.#resolveSpecifier(file, imported.specifier)) {
      const value = this.lookup(target, imported.exportedAs, property, depth + 1);
      if (value !== null) return value;
    }
    return null;
  }

  /**
   * The members of a constant **array** of permission codes
   * (`const READ = ['a', 'b'] as const`), followed through imports like
   * {@link lookup} (issue #1123). `null` when no such constant is reachable, or
   * when the one found holds a member that is not a string literal — a partial
   * answer would drop a code without saying so.
   */
  lookupArray(file: string, name: string, depth = 0): readonly string[] | null {
    if (depth > 4) return null;
    const facts = this.#factsFor(file);
    if (!facts) return null;
    facts.arrays ??= collectArrays(facts.source);
    if (facts.arrays.has(name)) return facts.arrays.get(name) ?? null;
    const imported = facts.imports.get(name);
    if (!imported) return null;
    for (const target of this.#resolveSpecifier(file, imported.specifier)) {
      const value = this.lookupArray(target, imported.exportedAs, depth + 1);
      if (value !== null) return value;
    }
    return null;
  }

  #factsFor(file: string): FileFacts | null {
    if (this.#facts.has(file)) return this.#facts.get(file) ?? null;
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      this.#facts.set(file, null);
      return null;
    }
    const source = blankComments(raw);
    const facts: FileFacts = {
      source,
      scalars: collectScalars(source),
      objects: collectObjects(source),
      imports: collectImports(source),
    };
    this.#facts.set(file, facts);
    return facts;
  }

  /** Candidate files a specifier may resolve to, in preference order. */
  #resolveSpecifier(from: string, specifier: string): string[] {
    if (specifier === '@endora-commerce/contracts') return this.#contractsSources();
    if (!specifier.startsWith('.')) return [];
    const base = resolve(dirname(from), specifier);
    const candidates = [
      base.replace(/\.js$/, '.ts'),
      base.replace(/\.js$/, '.tsx'),
      `${base}.ts`,
      `${base}.tsx`,
      join(base, 'index.ts'),
      base,
    ];
    return candidates.filter((c) => existsSync(c) && statSync(c).isFile());
  }

  /**
   * `@endora-commerce/contracts` re-exports everything from its barrel, so following the
   * barrel would mean parsing every `export *`. Scanning the package's own
   * sources for the constant reaches the same answer in one hop.
   */
  #contractsSources(): string[] {
    if (this.#contractsFiles !== null) return this.#contractsFiles;
    const files: string[] = [];
    if (existsSync(CONTRACTS_SRC)) {
      for (const entry of readdirSync(CONTRACTS_SRC, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.ts')) files.push(join(CONTRACTS_SRC, entry.name));
      }
    }
    this.#contractsFiles = files;
    return files;
  }
}

/**
 * Replace comment and regular-expression bodies with spaces, preserving offsets
 * and string literals.
 *
 * A regex literal is a `/` in a position where an expression may start (after an
 * operator, a bracket or a keyword), which is what distinguishes it from
 * division — division follows a value. Blanking them keeps a matcher written as
 * a pattern, this file's included, from reading as the thing it matches.
 */
function blankComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    // A `/` straight after a `<` is a JSX closing tag (`</span>`), never a
    // regular expression: blanking it as one would blank the rest of the line,
    // and with it a gate written after the tag (issue #1105).
    if (c === '/' && next !== '/' && next !== '*' && source[i - 1] !== '<' && startsExpression(out)) {
      const end = skipRegex(source, i);
      out += '/';
      for (let k = i + 1; k < end; k += 1) out += source[k] === '\n' ? '\n' : ' ';
      out += end < source.length ? '/' : '';
      i = end + 1;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (c === '/' && next === '*') {
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += '  ';
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const end = skipString(source, i);
      out += source.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** True when the last significant character allows an expression to start. */
function startsExpression(emitted: string): boolean {
  // Walked back from the end rather than trimmed with a regular expression:
  // trimming copied the whole emitted prefix on every `/`, which is quadratic in
  // a file's length and made the admin shell's largest components dominate the
  // walk (issue #1106).
  let end = emitted.length;
  while (end > 0 && /\s/.test(emitted[end - 1] ?? '')) end -= 1;
  if (end === 0) return true;
  const last = emitted[end - 1] ?? '';
  if ('([{,;:=!&|?+-*%~^<>'.includes(last)) return true;
  return /\b(?:return|typeof|case|in|of|new|delete|void|do|else)$/.test(
    emitted.slice(Math.max(0, end - 8), end),
  );
}

/** Index of the closing `/` of the regex literal starting at `i`. */
function skipRegex(source: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < source.length) {
    const c = source[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '\n') return j - 1;
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return j;
    j += 1;
  }
  return j;
}

function collectScalars(source: string): Map<string, string> {
  const scalars = new Map<string, string>();
  const re = /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=;]+)?=\s*(['"])([^'"]*)\2/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[1] && m[3] !== undefined) scalars.set(m[1], m[3]);
  }
  return scalars;
}

/** Flat `{ KEY: 'code' }` permission maps; nothing in the tree nests one. */
function collectObjects(source: string): Map<string, Map<string, string>> {
  const objects = new Map<string, Map<string, string>>();
  const re = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^={;]+)?=\s*\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const name = m[1];
    const body = m[2];
    if (!name || body === undefined) continue;
    const entries = new Map<string, string>();
    const propRe = /([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"]*)\2/g;
    let p: RegExpExecArray | null;
    while ((p = propRe.exec(body)) !== null) {
      if (p[1] && p[3] !== undefined) entries.set(p[1], p[3]);
    }
    if (entries.size > 0) objects.set(name, entries);
  }
  return objects;
}

/**
 * `const NAME = ['a', 'b']` (optionally typed, `as const`), each member a string
 * literal; a constant array holding anything else maps to `null`, so a reader
 * reports it rather than reading part of it. One pass, each literal read once.
 */
function collectArrays(source: string): Map<string, readonly string[] | null> {
  const arrays = new Map<string, readonly string[] | null>();
  const re = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=;]+)?=\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const name = m[1];
    if (!name) continue;
    const open = m.index + m[0].length - 1;
    const body = readBalanced(source, open);
    const members: string[] = [];
    let literal = true;
    for (const part of splitArguments(body)) {
      const element = part.trim();
      if (element === '') continue;
      const code = /^(['"])([^'"]*)\1$/.exec(element)?.[2];
      if (!code) {
        literal = false;
        break;
      }
      members.push(code);
    }
    arrays.set(name, literal ? members : null);
    re.lastIndex = open + body.length + 1;
  }
  return arrays;
}

function collectImports(source: string): Map<string, { exportedAs: string; specifier: string }> {
  const imports = new Map<string, { exportedAs: string; specifier: string }>();
  const re = /import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const clause = m[1];
    const specifier = m[2];
    if (!clause || !specifier) continue;
    for (const part of clause.split(',')) {
      const named = /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(
        part.trim(),
      );
      if (!named?.[1]) continue;
      imports.set(named[2] ?? named[1], { exportedAs: named[1], specifier });
    }
  }
  return imports;
}
