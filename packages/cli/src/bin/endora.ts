#!/usr/bin/env node
/**
 * `endora` — the argv layer, and nothing else.
 *
 * Three properties are contract (`contracts/cli-surface.md` §1–§2):
 *
 *   * **`node:util`'s `parseArgs`**, so the program takes no dependency to read
 *     its own arguments, and an unrecognised flag is a refusal rather than a
 *     silent ignore.
 *   * **non-interactive by default, and guaranteed** (`cli-product.md` R2.5c,
 *     amending R2.5). A value the tool invented is still a value nobody
 *     reviewed, and nothing here invents one: a command that resolves inputs
 *     prints a provenance line whose `defaulted=` is `0`. What the amendment
 *     added is a *fallback* — on a terminal, a missing **required** input is
 *     asked for rather than refused. A prompt is issued only when stdin and
 *     stdout are both TTYs, `--non-interactive` and `--dry-run` are absent and
 *     no CI marker is set; failing any of those, a missing required input is
 *     exit `1` naming every one of them and the flag that supplies each, in one
 *     refusal. No command may block on a question nobody can answer.
 *   * **one meaning per exit code.** `0` did what it was asked and found nothing
 *     to report; `1` a finding or a refusal the author can act on; `2` an input
 *     it could not read. `2` is never reported as clean and never merged into
 *     `1`: a run that could not read its input has said nothing about the tree.
 *
 * It reads no configuration file. There is no `.endorarc` and no environment
 * variable that changes a verdict.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// Every verb's module is loaded by the verb that runs it, never up here. `check`'s
// rules import the TypeScript compiler, and a static import of any verb reached
// it: about two seconds of CPU before `endora dev` spawned its first layer, or
// `--help` printed a line, for a compiler neither calls (issue #250).

const USAGE_TEMPLATE = `endora — scaffolding and conformance tooling for Endora Commerce modules.

Usage:
  endora new module <id> --name <text> --description <text> [options]
  endora new migration <moduleId> --name <slug> [--dry-run]
  endora new instance <dir> [--module <id>...] [--without <member>...] [--deployment <name>]
                            [--registry <url>] [--topology single-host|three-host] [--demo]
                            [--dry-run]
  endora new storefront <dir> [--registry <url>] [--<input> <value>...] [--dry-run]
  endora install [<dir>] [--only api|admin|storefront[,...]] [--public-url <origin>]
                         [--api-url <origin>] [--admin-url <origin>[/<path>]]
                         [--storefront-url <origin>]
                         [--sales-channel <code>] [--revalidate-secret <secret>]
                         [--admin-email <e>] [--admin-password <p>] [--admin-first-name <f>]
                         [--admin-last-name <l>] [--demo | --no-demo] [--without <member>...]
                         [--no-services] [--no-storefront] [--storefront-dir <path>]
                         [--module <id>...] [--deployment <name>] [--registry <url>]
                         [--topology single-host|three-host] [--non-interactive] [--dry-run]
  endora generate [--dry-run]
  endora dev [--storefront-dir <path>] [--no-storefront]
  endora build overlays [--watch]
  endora upgrade [<version>] [--storefront-dir <path>] [--no-storefront] [--dry-run]
  endora upgrade --finish [--dry-run]
  endora --help

\`endora new module\` writes a module package that is composed by the platform,
gated by the operator, discoverable in the command palette and correct on its
first commit. It does not author the package's package.json: that file is
rendered by the platform's own manifest generator, so the two cannot disagree.

Inside an instance — the tree \`endora new instance\` wrote — it writes an
overlay module instead: apps/<deployment>/modules/<id>/, which the instance
composes from its deployment tree. It takes --name, --description, --depends,
--permission, --entities, --tenant-scope, --ports, --admin, --action,
--activation-setting, --non-deactivatable and --dry-run there, and refuses the
flags an overlay cannot take (--worker, --subscriber, --dir, --scope), naming
why.

Options for \`new module\`:
  --name <text>                 the module's human-readable name (required)
  --description <text>          one sentence; seeds the package description (required)
  --dir <path>                  where to write (default: the workspace's module tree)
  --scope <@scope/>             the npm scope; must be the workspace's own
  --depends <id>[,<id>...]      manifest dependencies (repeatable)
  --permission <code>=<label>   a permission code and its operator-facing label (repeatable)
  --action <id>=<route>         a command-palette action and the admin route it opens (repeatable)
  --icon <KnownIconName>        the icon for the emitted actions (default: Boxes)
\${adminOption}
  --entities                    own a table: an entity, a migration and the ./migrations subpath
  --tenant-scope <scope>        org-scoped | customer-scoped | global (default: org-scoped)
  --ports                       publish a type-only port other modules import (package: ./ports; overlay: ports.ts + providePort)
  --worker                      register a queue consumer through the module seam
  --subscriber                  register an event subscription through the module seam
  --activation-setting <code>   the Setting holding the operator's on/off choice
                                (default: <id>.enabled)
  --non-deactivatable <reason>  declare that the platform cannot run without this module
  --dry-run                     report what would be written; write nothing

\`endora new migration\` writes the next migration of an overlay module of the
deployment this instance runs as: apps/<deployment>/modules/<id>/migrations/
<YYYYMMDDTHHmmss>_<module>_<slug>.ts, with empty up() and down(). The platform reads
that directory file by file, so the file is the whole of registering it. An
installed package's migrations are its author's and are refused here.

\`endora new instance\` writes the repository that composes this platform for one
deployment: one workspace, one module list, and a copy of nothing. It is not a
fork of the platform and holds no file of it — the platform, the admin shell and
every module arrive as dependencies, so a fix in any of them reaches you through
\`endora upgrade\` with no file in your tree edited.

Options for \`new instance\`:
  <dir>                         where to write. Required; it must be empty, or
                                hold nothing but a \`.env\` you placed there. Its
                                basename becomes the workspace name
  --module <id>[,<id>...]       a module to install (repeatable). The set is
                                closed over the manifests' own dependencies.
                                Given none, it writes the smallest set that
                                composes — the modules the platform cannot run
                                without, closed the same way
  --without <member>[,<member>...]
                                a member not to write (repeatable): \`admin\` or
                                \`docs\`. The default is every member; \`backend\`
                                cannot be declined, because it is what composes the
                                platform. The module list is the same either way
  --deployment <name>           the directory under \`apps/\` holding your overlay
                                modules and your divergence declaration, and the
                                value of \`DEPLOYMENT\` (default: the workspace name)
  --registry <url>              the endpoint the instance installs
                                \`@endora-commerce/*\` from. It writes an \`.npmrc\`
                                naming that endpoint, with the token as an
                                environment reference and never as a value
  --topology <name>             which machine layout the EXAMPLE deployment files
                                in \`deploy/\` describe: \`single-host\` (default) puts
                                every layer on one machine, \`three-host\` writes one
                                compose example and one \`.env.example\` per machine
                                for a backend, a storefront and an admin that scale
                                apart. It selects; it records nothing — no file in
                                the tree carries the value and nothing reads it back
  --demo                        this instance is for evaluating: add the demo shop's
                                composition to the module list, so \`pnpm run cli
                                demo seed\` wires the modules' example rows together
                                — products sold on the default channel, the demo
                                administrators holding their roles. It writes no
                                file; leave it out for an instance you trade from
  --dry-run                     report every file it would write, the resolved
                                module set with its closure, and every omission;
                                write nothing

\`endora install\` is the one command: it writes the instance and the storefront
beside it, starts the development
services, installs, generates, builds, migrates, installs every module and creates
the administrator — the sequence \`endora new instance\` prints and nothing else. It
composes the two \`new\` commands and reimplements neither, and every step is echoed
before it runs so an operator can reproduce any one of them by hand. A failing step
exits with that step's own code and prints what is left.

With no \`--module\` it installs every module of the open-source set, each switched
on; switch any of them off later under Modules in the admin, without losing its
data. Run where nothing of ours is installed beside the target — from an empty
directory, or through \`npx\` — it first installs this release's packages into a
temporary directory to read the module set from, and removes it when done.

The API, the Admin UI and the storefront can each be stood up on a machine of its
own: \`--only\` names the components this run stands up here — api, admin, storefront —
and the run is told where the others are by origin. Without the API it touches no
database and no service and creates no administrator; the admin alone is the same
instance tree with one artefact built from it, and the storefront alone writes no
instance at all. Absent, all three are stood up, as before.

At a terminal it asks what the flags below did not answer — seven questions when it
stands up every part, and Enter takes the recommendation wherever there is one: every
part, the services started. The demo question has no recommendation and the administrator has no
default. Every question has a flag; with \`--non-interactive\`, \`--dry-run\`, a CI
marker or no terminal it asks nothing, and a missing answer is one refusal naming
every flag still owed.

Options for \`install\`:
  <dir>                         where the instance goes; it must be empty, or hold
                                nothing but a \`.env\` you placed there. Asked at a
                                terminal (recommending \`./endora-commerce\`),
                                required everywhere else
  --only <component>[,<component>...]
                                the components this run stands up on this machine
                                (repeatable): \`api\`, \`admin\`, \`storefront\`. Absent,
                                all three. \`api\` is the instance, migrated, with its
                                administrator; \`admin\` without \`api\` writes the same
                                instance tree and runs \`pnpm install\` and \`pnpm run
                                build:admin\` in it — no database, no service;
                                \`storefront\` without the other two writes the
                                storefront at <dir> and no instance. A flag that
                                answers a question the selection removed is refused
  --api-url <origin>            the API's public origin — scheme and host, an optional
                                port, no path. Required when \`api\` is not in
                                \`--only\`: the admin bundle and the storefront are
                                built against it. With \`api\`, it is what the API is
                                told its own public address is
  --public-url <origin>         one host with paths: the storefront at \`/\`, the admin
                                under \`/admin\`, the API under \`/api\`. It stands for
                                \`--api-url <origin>\`, \`--storefront-url <origin>\` and
                                \`--admin-url <origin>/admin\`, and is refused beside
                                any of them. What answers on that host has to route
                                by path; the closing block says how
  --admin-url <origin>[/<path>] where the admin is served: for the API, its allow-list
                                entry (\`CORS_ALLOWED_ORIGINS\`) and \`ADMIN_BASE_URL\`;
                                for the admin, the base path its bundle is built for
                                (\`https://example.com/admin\`). Not given, its
                                development address stands
  --storefront-url <origin>     where the storefront is served. Required for a
                                storefront without \`api\`; with \`api\` it is the
                                API's allow-list entry and where it sends revalidation
  --sales-channel <code>        the Sales Channel a storefront stood up without \`api\`
                                sells on (default: \`default\`, the code the platform
                                creates its default channel with)
  --revalidate-secret <secret>  the secret the API and the storefront share. Required
                                for a storefront without \`api\` — the value the API's
                                \`.env\` holds. A run with \`api\` generates it once when
                                it is not given, writes it and never prints it
  --admin-email <address>       the administrator you sign in as. All four are
  --admin-password <secret>     required: nothing else creates an account, and the
  --admin-first-name <text>     password is never generated — it is the one value
  --admin-last-name <text>      you have to remember
  --demo | --no-demo            whether to seed every installed module's example
                                data. Required — asked at a terminal — and
                                deliberately with no default:
                                an instance you will sell from wants none of it and
                                one you are evaluating wants it before the first
                                screen. \`--demo\` also adds the demo shop's
                                composition to the module list, which is what
                                wires those rows into one shop. Seeding runs last
                                and a failure in it does not fail the install
  --no-services                do not start PostgreSQL, Redis, Meilisearch and the
                                mail catcher, and do not write their addresses into
                                the instance's \`.env\`. Use it when you run those
                                services yourself
  --without <member>[,<member>...]
                                a member of the instance not to write (\`admin\`,
                                \`docs\`), passed to \`new instance\`; the default is
                                every member
  --no-storefront               write the instance alone. Without it the storefront is
                                written too: copied out of a checkout of this
                                repository when the run is inside one, and from the
                                reference storefront this CLI carries anywhere else
  --storefront-dir <path>       where the storefront goes (default: \`<dir>-storefront\`,
                                a SIBLING — inside the instance it would be swept into
                                that workspace and become a member of it)
  --module, --deployment, --registry, --topology
                                passed through to \`new instance\` unread
  --non-interactive             ask nothing, even at a terminal
  --dry-run                     report every file and every step; write nothing,
                                start nothing, run nothing and ask nothing

\`endora dev\` is what an instance's \`pnpm run dev:all\` runs: the API (\`pnpm run
start\`), the admin preview (\`pnpm run preview:admin\`) and, when there is one, the
storefront beside the instance (its \`pnpm run dev\`), in one terminal with each
line prefixed by its layer. Ctrl-C stops all of them; any one ending stops the
rest and names which. It changes no layer's own build or start command — each is
still deployed on its own. Run it from the instance's root.

Options for \`dev\`:
  --storefront-dir <path>       where the storefront is (default: \`<dir>-storefront\`
                                beside the instance, when it exists)
  --no-storefront               start the API and the admin preview only

\`endora build overlays\` compiles the instance's overlay modules (\`apps/<deployment>/
modules/*\`) with its own \`tsc -p backend/tsconfig.apps.json\` into \`backend/dist/apps\`,
after refusing a nested module or one that is a package in disguise, and mirrors their
runtime assets (\`i18n/*.json\`) beside the code. The instance's \`build\` script runs it.

Options for \`build overlays\`:
  --watch                       recompile and re-mirror on every change (\`dev\`)

\`endora upgrade\` is what an instance's \`pnpm run upgrade\` runs: it moves every package
of the release this CLI belongs to — the platform, every module, the admin shell,
the contracts — to one version, in every member of the instance and in the
storefront beside it, then installs and runs the instance's own \`setup\` (generate,
build, type-check, migrate, install any module the release adds). An exact pin stays exact and
a caret stays a caret; a package that is not part of the release — a module versioned on its own, a
third-party library — is left as written and named. Every precondition is checked
before anything is written, every command is printed before it runs, and a failure
exits with that step's own code and prints what is left. Already at the version, it
says so and does nothing. It never goes back: migrations do not run backwards.

Options for \`upgrade\`:
  [<version>]                   the release to move to, exactly (\`0.102.0\`). Absent,
                                the registry's latest
  --storefront-dir <path>       where the storefront is (default: \`<dir>-storefront\`
                                beside the instance, when it exists)
  --no-storefront               leave every storefront alone
  --dry-run                     report every range it would move, every lockfile
                                entry it would drop and every command; write nothing
                                and run nothing
  --finish                      the second half, which \`upgrade\` hands to the CLI its
                                install put in place: bring the wiring files (entry
                                points, \`backend/tsconfig.apps.json\`, the build scripts)
                                to this release's rendering — a file you edited is
                                reported, not overwritten — then run \`setup\`

\`endora generate\` renders the two files an instance's admin project is built
from and commits neither: the contribution registry of the module packages this
instance installed, and the stylesheet enumeration that makes their utility
classes survive Tailwind's scan. Both are facts about the install rather than
about the tree, so they are regenerated after every \`pnpm install\` and are
git-ignored. Run it anywhere inside the instance; it finds the workspace root
upwards. It reports every package the discovery excluded, because a linked
package is invisible to this instance's runtime discovery too. Before rendering,
it declares in the root package.json — at the platform's range — and installs
every package of this CLI's release carrying a module an installed module needs
and the instance does not have yet, unless every deployment omits it: that is
how a module a release newly requires reaches an instance \`pnpm run upgrade\`
moved. With --dry-run it names them, and writes and runs nothing.

\`endora new storefront\` copies the reference storefront into a directory you
then own outright — out of this repository when it is run inside a checkout of
it, and out of the copy this CLI carries anywhere else (the same files, already
rewritten, without the reference's own screenshot baselines) — and rewrites
every declaration in it that names something above the storefront's own directory: each \`workspace:\` range
into published semver, each configuration file the storefront extends into a
vendored standalone copy, and each glob naming the workspace's package tree into
the place a standalone application finds those packages. It keeps no channel back
to what it wrote — a scaffold that did would be a kit wearing a different name
(D-195). An outward declaration it cannot make standalone is a refusal, never a
file copied out unchanged.

Options for \`new storefront\`:
  <dir>                         where to write. Required; it must be empty, or
                                hold nothing but a \`.env\` you placed there
  --<input> <value>             a value for one of the inputs the reference
                                storefront declares, named after the variable in
                                lower case with underscores as dashes —
                                \`--next-public-api-base-url https://api.example.com\`.
                                Inputs resolve in one fixed order: this flag,
                                then a \`.env\` already in the target directory,
                                then a prompt if you are on a terminal, then a
                                refusal naming every one that is still missing.
                                Run with \`--dry-run\` to see the list first
  --non-interactive             refuse rather than ask, even on a terminal
  --registry <url>              the endpoint the scaffold installs \`@endora-commerce/*\`
                                from. It writes an \`.npmrc\` naming that endpoint for the
                                scopes the storefront declares, with the token as
                                \`\${ENDORA_NPM_TOKEN}\` — an environment reference pnpm
                                expands at install time, so the file holds no secret and
                                is committable. Omitted, it writes no \`.npmrc\` at all,
                                which is what a consumer of the public registry holds
  --dry-run                     report the copy, every rewrite and every omission;
                                write nothing

\`endora check\` evaluates the platform's whole static-check estate against one
module package. Every rule in that estate gets exactly one verdict on every run —
it ran (clean, or with findings), it is \`not-applicable\` because the package
declares no subject for it or because its subject is the platform repository, it
is \`unreadable\` because an input the author can supply is absent, or it is
\`pending\` because this build has no package-scope host for it yet. A rule that
is neither run nor explained is the silent skip the whole design refuses, which
is why the incompleteness is **printed** rather than waived: while any rule is
\`pending\` the run exits 2 and names the phase that lands it.

Options for \`check\`:
  [path]                        the module package to check (default: the working
                                directory, or the nearest ancestor declaring
                                \`endora: { "type": "module", "id": … }\`)
  --rule <id>                   evaluate only this rule (repeatable). It can only
                                remove; there is no flag that adds a rule, changes
                                a verdict or relaxes a refusal
  --as-platform                 read every acknowledged finding as a finding. The
                                package's own ledger answers the author's question
                                (is my module in the state I decided it should be
                                in?) and never the platform's (does this module
                                satisfy the rules we admit modules on?)
  --list-rules                  print the estate and each rule's classification

Exit codes: 0 the estate was completely evaluated and found nothing; 1 it was
completely evaluated and there are findings; 2 the picture is incomplete — some
rule could not be read, or has no host in this build. \`findings=<n>\` is on the
arithmetic line whatever the code is.
`;

/**
 * The usage text, with the sidebar sections `--admin` accepts read from
 * `AdminNavSectionNameSchema` — the set `new module` validates against — so the
 * help cannot drift from the refusal again (issue #444: a hand-written list
 * omitted `crm` and `work`). Loaded on demand, like every verb, so a run that
 * prints no help never imports the contracts.
 */
/** Where an option's description starts in the usage text, and how wide it runs. */
const USAGE_DESCRIPTION_COLUMN = 32;
const USAGE_DESCRIPTION_WIDTH = 60;

async function usage(): Promise<string> {
  const { AdminNavSectionNameSchema } = await import('@endora-commerce/contracts');
  const text =
    'emit the ./admin layer: a gated screen and the sidebar entry that opens it, in the ' +
    `named section (${AdminNavSectionNameSchema.options.join(', ')}). Needs a --permission`;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > USAGE_DESCRIPTION_WIDTH) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  lines.push(line);
  const option = '  --admin <navSection>'.padEnd(USAGE_DESCRIPTION_COLUMN);
  const indent = ' '.repeat(USAGE_DESCRIPTION_COLUMN);
  return USAGE_TEMPLATE.replace('${adminOption}', option + lines.join(`\n${indent}`));
}

interface Parsed {
  readonly values: Record<string, string | boolean | string[] | undefined>;
  readonly positionals: readonly string[];
}

/**
 * `strict: true` stays, and the option table grows instead.
 *
 * `endora new storefront` accepts one flag per input the reference storefront
 * **declares** (feature 117, FR-010), and those names are the storefront's
 * rather than this program's. Parsing that subcommand leniently was the obvious
 * alternative and is the wrong one: it would turn a typo'd
 * `--next-public-api-base-ur` from a loud refusal into a silently unset required
 * input, which is the class of failure this whole feature exists to remove. So
 * the names are resolved from the declaration first and handed in here.
 */
function parse(argv: readonly string[], declaredInputFlags: readonly string[] = []): Parsed {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      ...Object.fromEntries(
        declaredInputFlags.map((flag) => [flag, { type: 'string' as const }]),
      ),
      help: { type: 'boolean', short: 'h' },
      rule: { type: 'string', multiple: true },
      'as-platform': { type: 'boolean' },
      'list-rules': { type: 'boolean' },
      name: { type: 'string' },
      description: { type: 'string' },
      dir: { type: 'string' },
      scope: { type: 'string' },
      depends: { type: 'string', multiple: true },
      permission: { type: 'string', multiple: true },
      action: { type: 'string', multiple: true },
      icon: { type: 'string' },
      admin: { type: 'string' },
      entities: { type: 'boolean' },
      ports: { type: 'boolean' },
      worker: { type: 'boolean' },
      subscriber: { type: 'boolean' },
      'tenant-scope': { type: 'string' },
      'activation-setting': { type: 'string' },
      'non-deactivatable': { type: 'string' },
      module: { type: 'string', multiple: true },
      without: { type: 'string', multiple: true },
      deployment: { type: 'string' },
      registry: { type: 'string' },
      topology: { type: 'string' },
      'non-interactive': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      watch: { type: 'boolean' },
      finish: { type: 'boolean' },
      // `endora install` (feature 125). `--no-*` is a flag of its own rather
      // than a negation `parseArgs` understands: the library has no negation,
      // and a default that is `true` needs a name to be turned off by.
      'no-services': { type: 'boolean' },
      'no-storefront': { type: 'boolean' },
      'storefront-dir': { type: 'string' },
      'admin-email': { type: 'string' },
      'admin-password': { type: 'string' },
      'admin-first-name': { type: 'string' },
      'admin-last-name': { type: 'string' },
      'revalidate-secret': { type: 'string' },
      // `specs/138-separate-components/` — which components this run stands
      // up, and where the others are.
      only: { type: 'string', multiple: true },
      'api-url': { type: 'string' },
      'admin-url': { type: 'string' },
      'storefront-url': { type: 'string' },
      'public-url': { type: 'string' },
      'sales-channel': { type: 'string' },
      demo: { type: 'boolean' },
      'no-demo': { type: 'boolean' },
    },
  });
  return { values, positionals };
}

function asString(value: string | boolean | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asList(value: string | boolean | string[] | undefined): readonly string[] {
  if (Array.isArray(value)) return value.flatMap((entry) => entry.split(','));
  return typeof value === 'string' ? value.split(',') : [];
}

function asFlag(value: string | boolean | string[] | undefined): boolean {
  return value === true;
}

/**
 * `endora new migration <moduleId> --name <slug>` — the argv half
 * (`specs/190-overlay-full-modules/` T101). Exit 1 for a refusal the author can
 * act on, 2 for a tree that is not an instance.
 */
async function runNewMigrationCommand(
  parsed: Parsed,
  positionals: readonly string[],
  cwd: string,
): Promise<number> {
  const { runNewMigration } = await import('../new-migration/index.js');
  const { ScaffoldHostError, ScaffoldInputError } = await import('../new-module/spec.js');
  if (positionals.length > 1) {
    process.stderr.write(
      `endora: \`new migration\` takes one module id; got ${String(positionals.length)} ` +
        `(${positionals.join(', ')}).\n`,
    );
    return 1;
  }
  try {
    const result = await runNewMigration({
      id: positionals[0],
      name: asString(parsed.values['name']),
      dryRun: asFlag(parsed.values['dry-run']),
      cwd,
    });
    process.stdout.write(
      `endora new migration ${result.moduleId} — ${result.shownPath}` +
        `${result.dryRun ? ' — dry run, nothing written' : ''}\n`,
    );
    if (result.dryRun) process.stdout.write(`\n${result.contents}`);
    process.stdout.write('\nNext steps, inside this instance:\n');
    result.nextSteps.forEach((step, index) => {
      process.stdout.write(`  ${String(index + 1)}. ${step}\n`);
    });
    return 0;
  } catch (error: unknown) {
    if (error instanceof ScaffoldInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof ScaffoldHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * `endora check` — the argv half.
 *
 * It resolves nothing and decides nothing: the package comes off the working
 * directory (or one positional), the verdicts come from the estate, and the exit
 * code is `runCheck`'s. A flag that could change a verdict is the configuration
 * this program does not have.
 */
async function runCheckCommand(
  parsed: Parsed,
  positionals: readonly string[],
  cwd: string,
): Promise<number> {
  const { estateIds, runCheck } = await import('../check/index.js');
  const { NotAModulePackageError } = await import('../check/layout.js');
  if (asFlag(parsed.values['list-rules'])) {
    for (const id of estateIds()) process.stdout.write(`${id}\n`);
    return 0;
  }
  if (positionals.length > 1) {
    process.stderr.write(
      `endora: \`check\` takes one package path; got ${positionals.length} ` +
        `(${positionals.join(', ')}).\n`,
    );
    return 1;
  }

  const rules = asList(parsed.values['rule']);
  const known = new Set(estateIds());
  const unknown = rules.filter((rule) => !known.has(rule));
  if (unknown.length > 0) {
    process.stderr.write(
      `endora: \`--rule\` names ${unknown.join(', ')}, which the estate does not hold. ` +
        `Run \`endora check --list-rules\` for the ids.\n`,
    );
    return 1;
  }

  try {
    const run = runCheck({
      cwd: positionals[0] === undefined ? cwd : resolve(cwd, positionals[0]),
      rules,
      asPlatform: asFlag(parsed.values['as-platform']),
    });
    for (const line of run.lines) process.stdout.write(`${line}\n`);
    return run.report.exitCode;
  } catch (error: unknown) {
    if (error instanceof NotAModulePackageError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    // Anything else is an input this run could not read, and a run that could
    // not read its input has said nothing about the tree.
    process.stderr.write(
      `endora: check could not read its input: ` +
        `${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}


/**
 * `endora new storefront` — the argv half.
 *
 * It decides nothing. The target comes off one positional, the population and
 * every rewrite come from the reference storefront in this checkout, and the
 * exit code is the refusal's class: an author-fixable refusal is 1, a checkout
 * this command cannot read a reference storefront out of is 2.
 */
async function runNewStorefrontCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
  declaredInputFlags: readonly string[],
  seams: MainSeams = {},
): Promise<number> {
  const { inputForFlag } = await import('../inputs/resolve.js');
  const { DeclarationLoadError } = await import('../inputs/declaration.js');
  const { MissingInputsError, runNewStorefront } = await import('../new-storefront/index.js');
  const { StorefrontHostError, StorefrontInputError } = await import(
    '../new-storefront/reference.js'
  );
  if (rest.length > 1) {
    process.stderr.write(
      `endora: \`new storefront\` takes one directory; got ${String(rest.length)} ` +
        `(${rest.join(', ')}).\n`,
    );
    return 1;
  }
  // The inputs, keyed by **variable name**: the flag is derived from the name
  // (`inputForFlag`), so a storefront declaring a variable this build has never
  // heard of is supplied by its own flag with nothing here to update.
  const inputs: Record<string, string> = {};
  for (const flag of declaredInputFlags) {
    const value = asString(parsed.values[flag]);
    if (value !== undefined) inputs[inputForFlag(flag)] = value;
  }

  try {
    const result = await runNewStorefront({
      ...(rest[0] === undefined ? {} : { dir: rest[0] }),
      ...(asString(parsed.values['registry']) === undefined
        ? {}
        : { registry: asString(parsed.values['registry'])! }),
      dryRun: asFlag(parsed.values['dry-run']),
      nonInteractive: asFlag(parsed.values['non-interactive']),
      inputs,
      cwd,
      ...(seams.packagedReferenceDir === undefined
        ? {}
        : { packagedReferenceDir: seams.packagedReferenceDir }),
    });
    const { plan } = result;
    process.stdout.write(
      `endora new storefront ${result.targetDir}${result.dryRun ? ' — dry run, nothing written' : ''}\n`,
    );
    process.stdout.write(
      `  ${result.dryRun ? 'would write' : 'wrote'} ${String(plan.files.length)} files, from ` +
        `${
          result.source.kind === 'checkout'
            ? result.source.dir
            : `the reference storefront this CLI carries (${result.source.dir})`
        }\n`,
    );
    for (const range of plan.ranges) {
      process.stdout.write(
        `  ${range.field}.${range.name}: ${range.from} -> ${range.to}\n`,
      );
    }
    for (const rewrite of plan.rewrites) {
      process.stdout.write(`  ${rewrite.file}: ${rewrite.specifier} -> ${rewrite.to}\n`);
    }
    for (const file of plan.files) {
      if (file.source === null && file.path !== 'package.json') {
        process.stdout.write(`  ${file.path} — ${file.note ?? ''}\n`);
      }
    }
    for (const omission of plan.omitted) {
      process.stdout.write(`  omitted ${omission.path} — ${omission.reason}\n`);
    }
    // R2.1 — one provenance line per run, accounting for every input, with a
    // `defaulted=` count that is contract-bound to `0`. It is printed on every
    // run including a dry one, because the claim it makes is about the run.
    process.stdout.write(`\n${result.provenance}\n`);
    for (const name of result.wouldPrompt) {
      process.stdout.write(`  would ask for ${name}\n`);
    }
    for (const name of result.wouldGenerate) {
      process.stdout.write(`  would generate ${name}\n`);
    }
    for (const name of result.unset) {
      process.stdout.write(`  left unset ${name} — optional\n`);
    }
    process.stdout.write(`\nNext steps:\n`);
    result.nextSteps.forEach((step, index) => {
      process.stdout.write(`  ${String(index + 1)}. ${step}\n`);
    });
    return 0;
  } catch (error: unknown) {
    // A missing required input is a ninth refusal class and it is exit `1`
    // (R7.2): the operator has something to supply, and the message names every
    // one at once rather than the first.
    if (error instanceof MissingInputsError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    if (error instanceof StorefrontInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    // A declaration this run could not read is a derivation failure, not an
    // operator input: R7.1 — asking a human to type a value the tool failed to
    // *read* is how a wrong value enters wearing the operator's authority.
    if (error instanceof DeclarationLoadError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    if (error instanceof StorefrontHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * `endora new instance` — the argv half.
 *
 * It decides nothing. The target comes off one positional, the module set and
 * every range come from the packages the command resolved, and the exit code is
 * the refusal's class: an operator-fixable refusal is 1, an input the run could
 * not read is 2 (`instance-tree.md` §4).
 */
/**
 * `endora generate` — the artefacts an instance is built from and commits none
 * of (`contracts/instance-tree.md` §2.6): its admin project's two, and its
 * documentation site's navigation, module map and per-module reference pages.
 *
 * It takes no positional: the instance is the workspace above the working
 * directory, so `pnpm -C admin run generate` and a client standing in the root
 * both answer the same. A positional would be a second way to name a tree the
 * run is already standing in.
 */
async function runGenerateCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
): Promise<number> {
  const {
    generateFindingsRefusal,
    generatePaletteRefusal,
    generateReport,
    GenerateHostError,
    GenerateInputError,
    runGenerate,
  } = await import('../generate/index.js');
  if (rest.length > 0) {
    process.stderr.write(
      `endora: \`generate\` takes no argument; got ${rest.join(', ')}. It renders the ` +
        `artefacts of the instance whose workspace root is above the current directory.\n`,
    );
    return 1;
  }
  try {
    const result = await runGenerate({
      cwd,
      dryRun: asFlag(parsed.values['dry-run']),
      // Before a step runs, so the install's own output has a heading.
      echo: (line) => process.stdout.write(`endora generate: ${line}\n`),
    });
    process.stdout.write(
      `endora generate ${result.root}${result.dryRun ? ' — dry run, nothing written' : ''}\n`,
    );
    for (const line of generateReport(result)) process.stdout.write(`  ${line}\n`);
    process.stdout.write(
      `  ${String(result.modules)} installed module package(s) in the population\n`,
    );
    // After the report, so the lines it refers to are already on the screen.
    const refusals = [generateFindingsRefusal(result), generatePaletteRefusal(result)].filter(
      (refusal): refusal is string => refusal !== null,
    );
    for (const refusal of refusals) process.stderr.write(`endora: ${refusal}\n`);
    if (refusals.length > 0) return 1;
    return 0;
  } catch (error: unknown) {
    if (error instanceof GenerateInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof GenerateHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

async function runNewInstanceCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
): Promise<number> {
  const { InstanceHostError, InstanceInputError, runNewInstance } = await import(
    '../new-instance/index.js'
  );
  if (rest.length > 1) {
    process.stderr.write(
      `endora: \`new instance\` takes one directory; got ${String(rest.length)} ` +
        `(${rest.join(', ')}).\n`,
    );
    return 1;
  }
  try {
    const result = await runNewInstance({
      ...(rest[0] === undefined ? {} : { dir: rest[0] }),
      modules: asList(parsed.values['module']),
      without: asList(parsed.values['without']),
      ...(asString(parsed.values['deployment']) === undefined
        ? {}
        : { deployment: asString(parsed.values['deployment'])! }),
      ...(asString(parsed.values['registry']) === undefined
        ? {}
        : { registry: asString(parsed.values['registry'])! }),
      ...(asString(parsed.values['topology']) === undefined
        ? {}
        : { topology: asString(parsed.values['topology'])! }),
      ...(asFlag(parsed.values['demo']) ? { demo: true } : {}),
      dryRun: asFlag(parsed.values['dry-run']),
      cwd,
    });
    const { plan, modules } = result;
    process.stdout.write(
      `endora new instance ${result.targetDir}` +
        `${result.dryRun ? ' — dry run, nothing written' : ''}\n`,
    );
    process.stdout.write(
      `  ${result.dryRun ? 'would write' : 'wrote'} ${String(plan.files.length)} files ` +
        `across ${plan.members.join(', ')}\n`,
    );
    for (const file of plan.files) {
      process.stdout.write(`  ${result.dryRun ? 'would write' : 'wrote'} ${file.path} — ${file.kind}\n`);
    }
    // §3 — the set, its closure and where the default came from, because a
    // module list nobody can see the derivation of is a list.
    process.stdout.write(
      `\n[modules] ${String(modules.ids.length)} in the set` +
        `${modules.defaulted ? ' (no --module given: the modules the platform cannot run without)' : ''}` +
        `: ${modules.ids.join(', ')}\n`,
    );
    if (modules.closure.length > 0) {
      process.stdout.write(`  added by closure: ${modules.closure.join(', ')}\n`);
    }
    if (plan.registry !== null) {
      process.stdout.write(`  installs from ${plan.registry}\n`);
    }
    for (const omission of plan.omitted) {
      process.stdout.write(`  omitted ${omission.path} — ${omission.reason}\n`);
    }
    process.stdout.write(`  wiring: ${String(result.wiringLines)} lines\n`);
    process.stdout.write(`\n${result.provenance}\n`);
    process.stdout.write(`\nNext steps:\n`);
    result.nextSteps.forEach((step, index) => {
      process.stdout.write(`  ${String(index + 1)}. ${step}\n`);
    });
    return 0;
  } catch (error: unknown) {
    if (error instanceof InstanceInputError) {
      process.stderr.write(`endora: [${error.refusal}] ${error.message}\n`);
      return 1;
    }
    if (error instanceof InstanceHostError) {
      process.stderr.write(`endora: [${error.refusal}] ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * `endora install` — the argv half (feature 125, FR-140…FR-161).
 *
 * It decides nothing of its own. Every value is a flag, the two trees are
 * written by the two `new` commands, and the exit code is either the refusal's
 * class — 1 for an operator-fixable refusal, 2 for an input it could not read —
 * or, when the pipeline ran and a step failed, **that step's own code** (FR-156).
 */
async function runInstallCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
  seams: MainSeams = {},
): Promise<number> {
  const { InstallHostError, InstallInputError, runInstall } = await import('../install/index.js');
  const { InstanceHostError, InstanceInputError } = await import('../new-instance/index.js');
  const { MissingInputsError } = await import('../new-storefront/index.js');
  const { StorefrontHostError, StorefrontInputError } = await import(
    '../new-storefront/reference.js'
  );
  if (rest.length > 1) {
    process.stderr.write(
      `endora: \`install\` takes one directory; got ${String(rest.length)} ` +
        `(${rest.join(', ')}).\n`,
    );
    return 1;
  }
  // `--demo` and `--no-demo` are two flags and one answer, so a run that gives
  // both is a run whose author believes two different things. Refused rather
  // than resolved by precedence: a precedence rule here would silently discard
  // half of what they typed.
  if (asFlag(parsed.values['demo']) && asFlag(parsed.values['no-demo'])) {
    process.stderr.write(
      'endora: `--demo` and `--no-demo` were both given, and they are the two answers to one ' +
        'question. Pass one.\n',
    );
    return 1;
  }
  const demo = asFlag(parsed.values['demo'])
    ? true
    : asFlag(parsed.values['no-demo'])
      ? false
      : undefined;
  try {
    const result = await runInstall({
      ...(rest[0] === undefined ? {} : { dir: rest[0] }),
      cwd,
      ...(seams.packagedReferenceDir === undefined
        ? {}
        : { packagedReferenceDir: seams.packagedReferenceDir }),
      modules: asList(parsed.values['module']),
      ...(asString(parsed.values['deployment']) === undefined
        ? {}
        : { deployment: asString(parsed.values['deployment'])! }),
      ...(asString(parsed.values['registry']) === undefined
        ? {}
        : { registry: asString(parsed.values['registry'])! }),
      ...(asString(parsed.values['topology']) === undefined
        ? {}
        : { topology: asString(parsed.values['topology'])! }),
      // A key only for a flag that was typed: the wizard reads *absent* as a
      // question still to ask, and a `true` here would be an answer nobody gave.
      ...(asFlag(parsed.values['no-storefront']) ? { storefront: false } : {}),
      ...(asString(parsed.values['storefront-dir']) === undefined
        ? {}
        : { storefrontDir: asString(parsed.values['storefront-dir'])! }),
      ...(asFlag(parsed.values['no-services']) ? { services: false } : {}),
      without: asList(parsed.values['without']),
      // Again a key only for a flag that was typed: `--only ''` is a selection
      // that names nothing and is refused, where no `--only` is all three.
      ...(parsed.values['only'] === undefined ? {} : { only: asList(parsed.values['only']) }),
      ...(asString(parsed.values['api-url']) === undefined
        ? {}
        : { apiUrl: asString(parsed.values['api-url'])! }),
      ...(asString(parsed.values['admin-url']) === undefined
        ? {}
        : { adminUrl: asString(parsed.values['admin-url'])! }),
      ...(asString(parsed.values['storefront-url']) === undefined
        ? {}
        : { storefrontUrl: asString(parsed.values['storefront-url'])! }),
      ...(asString(parsed.values['public-url']) === undefined
        ? {}
        : { publicUrl: asString(parsed.values['public-url'])! }),
      ...(asString(parsed.values['sales-channel']) === undefined
        ? {}
        : { salesChannel: asString(parsed.values['sales-channel'])! }),
      ...(demo === undefined ? {} : { demo }),
      ...(asString(parsed.values['admin-email']) === undefined
        ? {}
        : { adminEmail: asString(parsed.values['admin-email'])! }),
      ...(asString(parsed.values['admin-password']) === undefined
        ? {}
        : { adminPassword: asString(parsed.values['admin-password'])! }),
      ...(asString(parsed.values['admin-first-name']) === undefined
        ? {}
        : { adminFirstName: asString(parsed.values['admin-first-name'])! }),
      ...(asString(parsed.values['admin-last-name']) === undefined
        ? {}
        : { adminLastName: asString(parsed.values['admin-last-name'])! }),
      ...(asString(parsed.values['revalidate-secret']) === undefined
        ? {}
        : { revalidateSecret: asString(parsed.values['revalidate-secret'])! }),
      dryRun: asFlag(parsed.values['dry-run']),
      nonInteractive: asFlag(parsed.values['non-interactive']),
      // The pipeline's own output is the operator's: every step inherits the
      // descriptors, so what pnpm says is what they see, live.
      echo: (line: string) => void process.stdout.write(`${line}\n`),
    });
    return result.exitCode;
  } catch (error: unknown) {
    if (error instanceof InstallInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof InstallHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      // 2 for an input it could not read; a failed host install exits with
      // that step's own code, like every other step (FR-156, D-271).
      return error.exitCode;
    }
    // The two commands this one composes keep their own classes and their own
    // codes: a refusal they make is theirs, and reporting it as this command's
    // would lose the class `instance-tree.md` §4 assigns it.
    if (error instanceof InstanceInputError || error instanceof StorefrontInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof InstanceHostError || error instanceof StorefrontHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    if (error instanceof MissingInputsError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

/**
 * `endora dev` — the argv half of an instance's `pnpm run dev:all`
 * (`specs/136-open-source-publication/` GAP-7, FR-060).
 *
 * The terminal's interrupt reaches this process and is forwarded: each layer
 * runs in a process group of its own, so the supervisor — not the terminal —
 * decides the order things stop in, and a backgrounded watcher inside a layer
 * is stopped with it. An interrupt is exit 0: the operator asked for the stop.
 */
async function runDevCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
): Promise<number> {
  const { DevHostError, DevInputError, runDev } = await import('../dev/index.js');
  if (rest.length > 0) {
    process.stderr.write(
      `endora: \`dev\` takes no argument; got ${rest.join(', ')}. Run it from the root of ` +
        `the instance, as \`pnpm run dev:all\`.\n`,
    );
    return 1;
  }
  const storefrontDir = asString(parsed.values['storefront-dir']);
  if (asFlag(parsed.values['no-storefront']) && storefrontDir !== undefined) {
    process.stderr.write(
      'endora: `--no-storefront` and `--storefront-dir` were both given, and they are two ' +
        'answers to one question. Pass one.\n',
    );
    return 1;
  }
  const controller = new AbortController();
  const interrupt = (): void => controller.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    return await runDev({
      cwd,
      storefront: asFlag(parsed.values['no-storefront']) ? false : storefrontDir,
      write: (line: string) => void process.stdout.write(`${line}\n`),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    if (error instanceof DevInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof DevHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

/**
 * `endora upgrade [<version>]` — the argv half of an instance's
 * `pnpm run upgrade` (`specs/140-instance-upgrade/`). The pipeline's output is
 * the operator's: every command it runs inherits the terminal.
 */
async function runUpgradeCommand(
  parsed: Parsed,
  rest: readonly string[],
  cwd: string,
): Promise<number> {
  const { runUpgrade, runUpgradeFinish, UpgradeHostError, UpgradeInputError } = await import(
    '../upgrade/index.js'
  );
  // The second half of an upgrade, run by the CLI the first half installed (#1848).
  if (asFlag(parsed.values['finish'])) {
    if (rest.length > 0) {
      process.stderr.write('endora: `upgrade --finish` takes no version: it finishes the one installed.\n');
      return 1;
    }
    try {
      const finished = await runUpgradeFinish({
        cwd,
        dryRun: asFlag(parsed.values['dry-run']),
        echo: (line: string) => void process.stdout.write(`${line}\n`),
      });
      return finished.exitCode;
    } catch (error: unknown) {
      if (error instanceof UpgradeHostError) {
        process.stderr.write(`endora: ${error.message}\n`);
        return 2;
      }
      throw error;
    }
  }
  if (rest.length > 1) {
    process.stderr.write(
      `endora: \`upgrade\` takes one version at most; got ${rest.join(', ')}.\n`,
    );
    return 1;
  }
  const storefrontDir = asString(parsed.values['storefront-dir']);
  if (asFlag(parsed.values['no-storefront']) && storefrontDir !== undefined) {
    process.stderr.write(
      'endora: `--no-storefront` and `--storefront-dir` were both given, and they are two ' +
        'answers to one question. Pass one.\n',
    );
    return 1;
  }
  try {
    const result = await runUpgrade({
      cwd,
      version: rest[0],
      storefront: asFlag(parsed.values['no-storefront']) ? false : storefrontDir,
      dryRun: asFlag(parsed.values['dry-run']),
      echo: (line: string) => void process.stdout.write(`${line}\n`),
    });
    return result.exitCode;
  } catch (error: unknown) {
    if (error instanceof UpgradeInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof UpgradeHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/** What a test hands `main` instead of this machine's own answer. */
export interface MainSeams {
  /**
   * Where the packaged reference storefront is read from when no checkout is
   * above `cwd`. Defaults to the one this CLI's own build wrote into `dist`.
   */
  readonly packagedReferenceDir?: string | undefined;
}

export async function main(
  argv: readonly string[],
  cwd: string,
  seams: MainSeams = {},
): Promise<number> {
  // The one thing that has to happen **before** the parse: `new storefront`
  // accepts a flag per input the reference storefront declares, and those names
  // are the storefront's. Keyed on the two leading tokens rather than on a
  // heuristic over the whole of argv, so the answer never depends on whether a
  // flag's *value* happens to read like a subcommand.
  let declaredInputFlags: readonly string[] = [];
  if (argv[0] === 'new' && argv[1] === 'storefront') {
    const { storefrontInputFlags } = await import('../new-storefront/index.js');
    const { StorefrontHostError } = await import('../new-storefront/reference.js');
    const { DeclarationLoadError } = await import('../inputs/declaration.js');
    try {
      declaredInputFlags = await storefrontInputFlags(cwd, seams.packagedReferenceDir);
    } catch (error: unknown) {
      if (error instanceof StorefrontHostError || error instanceof DeclarationLoadError) {
        process.stderr.write(`endora: ${error.message}\n`);
        return 2;
      }
      throw error;
    }
  }

  let parsed: Parsed;
  try {
    parsed = parse(argv, declaredInputFlags);
  } catch (error: unknown) {
    process.stderr.write(`endora: ${error instanceof Error ? error.message : String(error)}\n`);
    process.stderr.write(`Run \`endora --help\` for the flags this build accepts.\n`);
    return 1;
  }

  const [command, subject, ...rest] = parsed.positionals;
  if (asFlag(parsed.values['help']) || command === undefined) {
    process.stdout.write(await usage());
    return command === undefined && !asFlag(parsed.values['help']) ? 1 : 0;
  }

  if (command === 'check') {
    return runCheckCommand(parsed, [subject, ...rest].filter((v) => v !== undefined), cwd);
  }

  if (command === 'install') {
    return runInstallCommand(parsed, [subject, ...rest].filter((v) => v !== undefined), cwd, seams);
  }

  if (command === 'generate') {
    return runGenerateCommand(parsed, [subject, ...rest].filter((v) => v !== undefined), cwd);
  }

  if (command === 'dev') {
    return runDevCommand(parsed, [subject, ...rest].filter((v) => v !== undefined), cwd);
  }

  if (command === 'build') {
    if (subject !== 'overlays' || rest.length > 0) {
      process.stderr.write(
        `endora: \`build\` builds one thing, \`overlays\`; got ` +
          `${[subject, ...rest].filter((v) => v !== undefined).join(' ') || '<none>'}.\n`,
      );
      return 1;
    }
    const { runBuildOverlays } = await import('../build-overlays/index.js');
    return runBuildOverlays({ cwd, watch: asFlag(parsed.values['watch']) });
  }

  if (command === 'upgrade') {
    return runUpgradeCommand(parsed, [subject, ...rest].filter((v) => v !== undefined), cwd);
  }

  if (command !== 'new') {
    process.stderr.write(
      `endora: unknown command "${command}". This build provides \`new module\`, ` +
        `\`new instance\`, \`new storefront\`, \`install\`, \`generate\`, \`dev\`, ` +
        `\`build overlays\`, \`upgrade\` and \`check\`.\n`,
    );
    return 1;
  }
  if (subject === 'storefront') {
    return runNewStorefrontCommand(parsed, rest, cwd, declaredInputFlags, seams);
  }
  if (subject === 'instance') {
    return runNewInstanceCommand(parsed, rest, cwd);
  }
  if (subject === 'migration') {
    return runNewMigrationCommand(parsed, rest, cwd);
  }
  if (subject !== 'module') {
    process.stderr.write(
      `endora: unknown subject "${subject ?? '<none>'}" for \`new\`. This build provides ` +
        `\`new module\`, \`new migration\`, \`new instance\` and \`new storefront\`; the other ` +
        `generators named in the scaffolding contract are not delivered.\n`,
    );
    return 1;
  }

  const { runNewModule } = await import('../new-module/index.js');
  const { ScaffoldHostError, ScaffoldInputError } = await import('../new-module/spec.js');
  const id = rest[0];
  if (rest.length > 1) {
    process.stderr.write(
      `endora: \`new module\` takes one id; got ${rest.length} (${rest.join(', ')}).\n`,
    );
    return 1;
  }

  try {
    const result = await runNewModule({
      ...(id === undefined ? {} : { id }),
      ...(asString(parsed.values['name']) === undefined
        ? {}
        : { name: asString(parsed.values['name']) }),
      ...(asString(parsed.values['description']) === undefined
        ? {}
        : { description: asString(parsed.values['description']) }),
      ...(asString(parsed.values['dir']) === undefined
        ? {}
        : { dir: asString(parsed.values['dir']) }),
      ...(asString(parsed.values['scope']) === undefined
        ? {}
        : { scope: asString(parsed.values['scope']) }),
      dependencies: asList(parsed.values['depends']),
      permissions: asList(parsed.values['permission']),
      actions: asList(parsed.values['action']),
      ...(asString(parsed.values['icon']) === undefined
        ? {}
        : { icon: asString(parsed.values['icon']) }),
      ...(asString(parsed.values['admin']) === undefined
        ? {}
        : { admin: asString(parsed.values['admin']) }),
      entities: asFlag(parsed.values['entities']),
      ports: asFlag(parsed.values['ports']),
      worker: asFlag(parsed.values['worker']),
      subscriber: asFlag(parsed.values['subscriber']),
      ...(asString(parsed.values['tenant-scope']) === undefined
        ? {}
        : { tenantScope: asString(parsed.values['tenant-scope']) }),
      ...(asString(parsed.values['activation-setting']) === undefined
        ? {}
        : { activationSetting: asString(parsed.values['activation-setting']) }),
      ...(asString(parsed.values['non-deactivatable']) === undefined
        ? {}
        : { nonDeactivatable: asString(parsed.values['non-deactivatable']) }),
      dryRun: asFlag(parsed.values['dry-run']),
      cwd,
    });

    if (result.overlay !== null) {
      const where = `apps/${result.overlay.deployment}/modules/${result.spec.id}`;
      process.stdout.write(
        `endora new module ${result.spec.id} — an overlay module in ${where}` +
          `${result.dryRun ? ' — dry run, nothing written' : ''}.\n` +
          (result.dryRun ? '\n' : ''),
      );
      for (const file of result.files) {
        process.stdout.write(
          result.dryRun ? `--- ${file.path}\n${file.content}\n` : `  wrote ${file.path}\n`,
        );
      }
    } else if (result.dryRun) {
      process.stdout.write(`endora new module ${result.spec.id} — dry run, nothing written.\n\n`);
      for (const file of result.files) {
        process.stdout.write(`--- ${file.path}\n${file.content}\n`);
      }
      process.stdout.write(
        `--- package.json\n(rendered by the platform's manifest generator once the sources ` +
          `above are on disk; this command composes no field of it)\n\n`,
      );
    } else {
      process.stdout.write(`endora new module ${result.spec.id} — ${result.packageName}\n`);
      for (const file of result.files) {
        process.stdout.write(`  wrote ${file.path}\n`);
      }
      for (const written of result.renderedManifests) {
        process.stdout.write(`  rendered ${written}\n`);
      }
    }

    process.stdout.write(
      `\nNext steps, inside this ${result.overlay === null ? 'repository' : 'instance'}:\n`,
    );
    result.nextSteps.forEach((step, index) => {
      process.stdout.write(`  ${String(index + 1)}. ${step}\n`);
    });
    return 0;
  } catch (error: unknown) {
    if (error instanceof ScaffoldInputError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 1;
    }
    if (error instanceof ScaffoldHostError) {
      process.stderr.write(`endora: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * Is this module the program the process was started to run?
 *
 * The comparison is between **realpaths**, and that is the whole content of the
 * function. A package manager does not invoke `dist/bin/endora.js` directly: it
 * links the `bin`, so `process.argv[1]` names the link — pnpm's shim execs
 * `node "$basedir/../@endora-commerce/cli/dist/bin/endora.js"`, a path running
 * through the `node_modules/@endora-commerce/cli` symlink into the
 * content-addressed store — while Node's ESM loader resolves a module URL to
 * its real location before evaluating it, so `import.meta.url` is the store
 * path. Comparing the two as written is therefore false for **every** consumer
 * who installed this package and true only in the checkout that developed it,
 * where nothing is linked. Measured on a `pnpm pack`ed tarball installed into a
 * scratch directory: `endora --help` printed nothing at all and exited 0.
 *
 * Both failure directions are worth naming. Answering *no* wrongly is the
 * silence above. Answering *yes* wrongly would run the program on `import
 * { main }`, which is what the `./` export exists for, so the negative case is
 * asserted as well.
 *
 * An `argv[1]` naming nothing on disk answers `false` rather than throwing:
 * `realpathSync` raises `ENOENT`, and an uncaught one here would turn a wrong
 * guess about the invocation into a crash before any command is dispatched.
 */
export function isDirectEntry(entry: string | undefined, moduleUrl: string): boolean {
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isDirectEntry(process.argv[1], import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.cwd());
}
