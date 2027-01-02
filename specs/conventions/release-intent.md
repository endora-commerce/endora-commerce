# Release intent — changesets

**Open this before changing anything a package publishes, and before cutting a release.** It
carries the rule (a pull request that changes what a package publishes carries a changeset),
the versioning model (lockstep, one `fixed` group), and the two `.changeset/config.json`
fields that look like boilerplate and decide whether the gate is looking at all. One of the
bodies `AGENTS.md` routes to; it is the single home for these rules, so never restate them in
`AGENTS.md` or in a tool-specific pointer file.

Release tooling is **Changesets** (`@changesets/cli`, a root devDependency), adopted by owner
ruling **D-107**; **D-108** set the versioning model, and the owner's ruling of 2026-10-01 replaced
its independent versioning with lockstep (below). Both are in
`specs/080-f4-real-scope/rulings.md` and are settled — do not re-open them, and in particular
do not reach for Lerna, `semantic-release` or conventional-commit inference.

**The rule: a pull request that changes what a package publishes carries a changeset.**
For every package in this repository today that reads "a file under `packages/`", which is the
entire trigger; `backend`, `admin`, `storefront` and `docs` are in the config's `ignore` list
and never need one — they are applications, and nobody consumes them by version.

It is stated as *publishes* rather than as a directory because the two came apart (D-162).
`changeset status` asks the directory question, and `@endora-commerce/platform` (!891) keeps a
manifest, two tsconfigs and a README under `packages/platform` while compiling five directories
of `backend/src` — so the CLI waives a changeset for the code the package ships and demands one
for the README, which ships in nothing. **The honest question is "does this commit change what
a published package emits?"**, and the answer is a function of the package's
`tsconfig.build.json`, not of a path. `check:release-intent -- --since`, the second command in
`release:changeset`, asks it; nothing else in this repository can. It is a `backend` script, not
a root one, so it is run as `pnpm --filter backend run check:release-intent -- --since <ref>`.

```bash
pnpm changeset             # write one (interactive)
pnpm changeset --empty     # record "this change carries no release meaning"
pnpm changeset:status      # what would be bumped
pnpm --filter backend run check:release-intent -- --since origin/master
                           # does this change what a published package emits?
pnpm run version:packages  # cut a release branch: consume the changesets, bump, commit
```

`pnpm changeset:version` is the bare CLI underneath and is **not** the step to run by hand:
it exits 0 when it bumps nothing, which is exactly what a broken `.changeset/config.json`
produces. `version:packages` wraps it with the two refusals that turn that silence into a
failure.

Where a change genuinely has no release meaning — a comment, a test, a rename crossing no
export — write the empty changeset rather than looking for a way past the gate. It puts a
human's "I looked, there is nothing to release" in the diff, where a reviewer can disagree
with it.

A good changeset is written **for the consumer of the package**, not for the reviewer of the
branch: name the exported symbol, and for a `major` give the old call and the new one, because
nothing else in this repository will tell an upgrader what to do. One file per meaning, not
one per pull request. **The bump level is your judgement and cannot be delegated** — that is
why D-107 chose this tool: a change to `@endora-commerce/contracts` can be breaking for
`@endora-commerce/admin-kit`, which depends on it, and inert for
`@endora-commerce/cms-components`, which does not; no commit prefix knows which. (This sentence
named `@endora-commerce/api-client` as the breaking side until 2026-09-11, a package D-202 had
deleted.)

**A changeset does not license a break of the contract surface.** A published port method, a
hookable action, its hook or outbox data and the other entries overlays compile against change
incompatibly only after one release that shipped them `@deprecated`, or as a ruled break with a
D-number, an upgrade note and a ledger entry (D-293.3, D-293.7). The changeset for such a change is
still required, and is still written for the consumer; the tiers, the deprecation grammar and the
exception are `contract-surface.md`'s. The comparison that holds them runs inside
`check:release-intent --since`, against the previous `v*` release tag (its row in
`check-inventory.md`).

**One level is not yours to choose: `major` is refused while the package is in `0.x`** (D-225,
owner ruling of 2026-09-11, amended 2026-09-13 — no package leaves `0.x` until a release
deliberately does, and the move to public npmjs is not that release: its first version is
`0.100.0`, D-234). Write
`minor`, and nothing is lost by it: `^0.7.0` is `>=0.7.0 <0.8.0`, so in a `0.x` series a minor
already takes every caret dependent out of range, which is the whole consumer-facing meaning of a
break, and *leaving the series* is the only thing `major` says that `minor` does not. The
instrument is `check:release-intent`'s `major-bump-in-a-zero-series`, which is derived per package
from that package's own manifest and has no override and no ledger — its one escape is deletion,
by the pull request that takes the estate to `1.0.0`. **It survives the npmjs move** (123 T7-D):
this sentence read *"by the merge request that performs the npmjs move"* until D-225's amendment,
and a `major` that slips through after publication is a `1.0.0` on npmjs, which cannot be taken
back. Its row in `check-inventory.md` says why it
had to be an instrument rather than a remembered rule: the failure is silent, because
`changeset status` reports a `major` as ordinary intent, which it is.

**Every release publishes every package at one number — lockstep** (owner, 2026-10-01; it
supersedes D-108's independent versioning and the `linked` group built around
`@endora-commerce/page-builder-core`). The internal pins are **exact**: `pnpm pack` turns every
`workspace:*` into the sibling's version, and the scaffold pins `@endora-commerce/contracts`
exactly (S1, closed as by design on that ground), so a package versioned on its own would pin a
sibling at a number the rest of the set never carried. `.changeset/config.json` expresses it as
**one `fixed` group** whose entries are a glob for the scope and the unscoped front door —
`["@endora-commerce/*", "create-endora-commerce"]` — and an empty `linked`. Changesets matches
group entries with picomatch (`@changesets/config@4`), so a package added under the scope joins
the group without an edit. One changeset on any package releases all of them, at the highest bump
any pending changeset declares: a patch to one package after `0.100.0` is `0.100.1` for every
package.

`check:release-intent` holds it: `outside-the-release-group` reports a public versionable package
the one `fixed` group does not cover — an unscoped package added beside the front door, a second
`fixed` group, or a `linked` group standing in for `fixed` — and `stale-group-member` reports a
group entry, name or glob, that matches no workspace package. Measured over the real manifests and
this config in `backend/test/unit/release/changeset-flow.test.ts`, which seeds its own base, in
both the `0.x` and the `1.x` regime: under `fixed` the caret regime no longer decides anything,
which is what the old `linked` table spent a paragraph explaining.

**The changesets that predate `0.100.0` are deleted by the release pull request that cuts
`0.100.1`** (owner, 2026-10-01). `0.100.0` was a hand-set of every manifest and consumed none of
them, so the nineteen files still pending afterwards describe work that version already shipped;
consuming them would release it twice. They are deleted there rather than on their own because
`release:changeset` refuses a branch that deletes changesets and produces no release artefact
(`vacuous-release`, D-212) — and while they are pending, lockstep plans every package at the
highest bump among them, `0.101.0`.

**The release pull request also re-records the read sizes.** After `version:packages`, on the
release branch, re-measure on a pristine clone and re-record every entry the `[read-size drift]`
block names, in one commit — ordinary pull requests leave drift inside the band alone
(`check-estate.md` § *When a read size is re-recorded*), so this is where the record returns to
`0 drifted`.

**The release pull request also adds the release's upgrade-notes page.** Each release has one,
`docs/docs/upgrading-an-instance/<version>.md`, with its Polish translation at the same path under
`docs/i18n/pl/docusaurus-plugin-content-docs/current/` and a pin
(`pnpm --filter backend run docs:translations:pin docs/docs/upgrading-an-instance/<version>.md`).
Copy the layout of the previous release's page: front matter `title: Upgrading to <version>` and
`sidebar_label: <version>`, then `# Upgrading to <version> {#after-<version with dashes>}`, its
sections at `##` with explicit `{#after-<…>-<topic>}` anchors. A release with nothing to do still
gets a page that says so. Nothing else is edited: the sidebar, the list on the hub page and the
navbar's latest-release link are derived from the files on disk and from
`@endora-commerce/platform`'s version (`docs/upgrade-notes.js`), and the docs build refuses a
platform version that has no page.

**The version step is `pnpm run version:packages`, and it runs locally.** It cuts a
`release/version-<date>` branch, runs `changeset version`, and refuses two things a bare
`pnpm changeset:version` cannot: a run with no changeset to consume, and a run that exited 0
having moved nothing it consumed. The second is the whole reason it exists — see the
`check:release-intent` row in `check-inventory.md`. It runs locally rather than in CI because a
version bump changes `packages/`, every change to `packages/` lands through a pull request,
and a CI job that could open one needs a push credential D-160.5 deferred and CI still does not
hold. The reasoning is in the script's own header, in full.
`release:changeset` recognises the resulting branch from the **diff**, and since feature 114
(D-212) it recognises it by what the branch **produced** rather than by what it consumed: a
moved `version` in a versionable package's manifest, an added `## <version>` CHANGELOG section,
or both. A branch that deleted changeset files and produced neither is refused, which is the
inverted question in its new clothes — and an added changeset, empty or not, reclassifies
nothing.

*Amended 2026-09-30.* The D-160.5 sentence above said the credential was deferred *"to the merge
request that makes a package public"*. That step has happened — the publication ruling of
2026-09-05 made the packages public — and it did not bring the credential, so the deferral no
longer points at a future step; it describes a standing state. On GitHub Actions the state is
visible in the workflows themselves: `grep -n 'contents:' .github/workflows/*.yml` shows no job
granted more than `contents: read`, so no job can push a release branch or open its pull request.
The rule is unchanged — the version step runs locally — and giving CI that credential is an open
decision for the owner, not one waiting on an event. `scripts/version-packages.mjs`' header says
the same.

**Publishing is a separate, deliberate step and it runs in CI.** Since the move to GitHub
(2026-09-29) it is `.github/workflows/publish.yml` (`specs/129-github-canonical-migration/`
T041), written to replace `.gitlab-ci.yml`'s `publish:packages` — a job that file still carries
and that no longer runs anywhere canonical. `workflow_dispatch` is the deliberate act, the
`npm-publish` environment holds the registry and its required reviewer, and the job requests npm
provenance and refuses to publish without it. It publishes through npm trusted publishing and
holds no npm token; what it can do is publish, not push, so it changes nothing in the paragraph
above. The workflow's own header lists every fail-closed refusal it carries; they are not restated here.

**A release is tried as a client takes it before the publish is dispatched**: on an instance
installed from npm at the last published release, moved to the release commit with that
release's own `pnpm run upgrade`. `acceptance:instance-upgrade`
(`.github/workflows/acceptance-instance-upgrade.yml`) does it, and it is green on the release
commit before anyone starts `publish.yml`; `.changeset/README.md` has the command that starts it.
No other gate can answer this: each starts from this repository's lockfile or from a fresh
install, and both resolve the libraries the release asks for, while an upgraded instance keeps
the versions its own lockfile holds. 0.118.0 was published past green gates and stopped at
`migrate` on every upgraded instance with the `pwa` module (issue #4027). A release that needs a
step by hand before the upgrade makes the test red: its upgrade page then names the step, and the
publish waits for the release owner's decision rather than for a green run.

**The packages are built where nothing can publish.** `publish:build` installs with dependency
install scripts, builds, and hands the `dist` directories on as an artefact; it names no
environment and has no `id-token: write`. `publish:packages` has it, so every one of its steps
could publish: it installs with `--ignore-scripts`, builds nothing and takes that artefact.
`backend/test/unit/ci/publish-credential-scope.test.ts` holds both halves, and that no workflow
reads an npm token. A workflow step that needs a credential of its own gets it on the step, never
on the job or the workflow.

**npm trusted publishing is the only way in.** npm exchanges the job's OIDC token for a
short-lived credential for one package, when that package names this workflow as its trusted
publisher (npm 11.5.1 or later; the job installs a pinned npm 11, Node 22 ships 10). Before the
first publish `scripts/npm-trusted-publishing-check.mjs` asks npm about every package whose version
is not on the registry yet, and the run stops with nothing published when one is refused. The entry
is the package owner's step, once per package: on npmjs, *Settings → Trusted publishing*, GitHub
Actions, organisation `endora-commerce`, repository `endora-commerce`, workflow file name
`publish.yml`, environment `npm-publish`, with `npm publish` allowed. Renaming the workflow file,
the environment or the repository needs a new entry on **every** package.

- **An entry that published nothing within 2 days of its creation expires**, and then counts as
  none: create it again. Create it on the day of the release, after the release pull request is
  merged and before the dispatch. An entry that has published once stays.
- **The registry shows a version only about 5 minutes after the publish** (0.118.0: the job ended
  at 11:46:49, the last version appeared at 11:51:39). Until then `npm view` does not find it, an
  install of the release fails, and a second dispatch takes the package for unpublished. Wait
  before confirming, tagging or dispatching again.

**A package that is new on npm** gets its first version by hand, because a trusted publisher can
only be set on a package that exists. The owner does this on the day of the release, before the
dispatch, on their own computer, signed in to npm with two-factor authentication, with npm 11.15 or
later. Without it the check above stops the release and names the package.

1. Stage a placeholder from an empty directory. It is not the package's code, so nothing built
   outside CI is ever published:

   ```bash
   npm init --yes
   ```

   ```bash
   npm pkg set name=@endora-commerce/<name> version=0.0.0-placeholder.0 license=MIT \
     description='Placeholder. Install the latest release instead.'
   ```

   ```bash
   npm stage publish --access public --tag placeholder
   ```

   Nobody can install a staged version. `npm stage list` shows it, and approving it creates the
   package:

   ```bash
   npm stage approve <stage-id>
   ```

2. Register this workflow, or enter the same on npmjs:

   ```bash
   npm trust github @endora-commerce/<name> --repo endora-commerce/endora-commerce \
     --file publish.yml --env npm-publish --allow-publish
   ```

3. Dispatch `publish.yml`, within 2 days. It publishes the release version with provenance and moves
   `latest` to it. Then deprecate the placeholder:

   ```bash
   npm deprecate @endora-commerce/<name>@0.0.0-placeholder.0 'Install the latest release instead.'
   ```

Do not publish the **release version** by hand instead: it would carry no provenance, the workflow
would skip the package as already published, and the new entry would expire before the next release.
Staging from the workflow is not an option either: npm accepts OIDC only for a package that exists,
so it would need a token in CI again.

**The first public version is a floor, and one instrument holds it for every release** (D-234;
123 §6a; `specs/137-open-source-launch/` N4). The first npmjs publish was `max(0.100.0, the highest
version any publishable package had reached)` — `0.100.0` — reached by a **hand-set** of `version`
in every publishable manifest on a `release/version-<n>` branch, never by `changeset version`,
which bumps minor by minor and could not get there. `check:release-intent --publish-registry
<npmjs>` refuses any publishable package below `FIRST_PUBLIC_VERSION`
(`public-version-below-the-declared-floor`, a refusal of that mode rather than a default-mode
finding, because every package was below the floor until the release branch set it). It
**stays**: after the first publish it refuses a package added to the workspace at a number of its
own — a new package joins at the release's current number — and a publish that would move npm's
`latest` down. Its network twin, `backend/scripts/first-publish-preconditions.ts`, asked npmjs
whether a publish really was the first and was deleted by the pull request after `0.100.0`, as
it was written to be: left in place it refused every later release.

**Tags: `privatePackages.tag` is `false`.** It is consulted only where changesets asks *which
private packages to tag* (`getUntaggedPrivatePackages`). Between the publication ruling of
2026-09-05 and D-267 there were none and the field decided nothing; from D-267 until
`specs/137-open-source-launch/` N3 there was one — `create-endora-commerce`, private until the
first npmjs publish — and `false` kept a release from writing a tag for a version no registry
served. Since N3 there is none again. A public package is git-tagged by `changeset publish` regardless of it
(`@changesets/cli@3.0.1`, `dist/git-tag.mjs`). So the field is now held for the **reader**
rather than for the tool — `check:release-intent`'s `tag-policy-unstated` is total in both
states: it requires `false` while any versionable package is private and, once nothing private
is left, requires the field to be explicitly present and boolean, so
that an absent one cannot be mistaken for a decision when it is the `@changesets/config@4`
default.

**Whether the repository carries a git tag for a release is a separate question and is the
owner's.**
Nothing in this repository decides it, and nothing here should: a tag is how you assert that
this exact tree is what a registry serves under that version, which git history alone cannot say
about a registry, and that assertion is worth making only once something is actually published.
The tag question is therefore not the same question as this field, and reading the two together
is what made the paragraph above wrong twice.

**The release page and the Discord post are keyed on that tag, and on nothing earlier.**
`.github/workflows/release.yml` runs on a pushed `vX.Y.Z` tag and does two things in one job:
`backend/scripts/release-notes.ts` assembles the notes from the per-package `CHANGELOG.md`
sections the previous `v*` tag did not have — deduplicated by id and text, because one changeset
lands in every package it names, so 73 changelogs carry some 50 changes — and
`gh release create --verify-tag` publishes them as the GitHub Release, the summary as the
description and the full per-package text as an asset (one release is ~470 kB of changelog
against a 125 000-character description limit); then, when the `DISCORD_WEBHOOK_URL` repository
secret is set, the same job posts the title, the link, the census and the first highlights to
Discord. Three consequences, each written from a failure shape this repository already knows:

- **A tag on a commit whose changelogs gained no section gets no release page.** The script exits
  2 and the job stops. The alternative is a page saying "0 packages", which is the silent green in
  a new costume.
- **A re-pushed tag is refused**, not re-described: `gh release view` finding a release ends the
  job. Delete the page first if it is wrong, then push the tag again.
- **The post is a step of that job, not a workflow on `release: published`.** A release created
  with `GITHUB_TOKEN` starts no workflow, so a separate announcer would fire for a release clicked
  together in the browser and never for the one the job creates. The tag — not the publish and
  not the release event — is the one trigger.

**The documentation site is published from the same tag.** `.github/workflows/publish-docs.yml`
runs on that push too, refuses a tag `master` does not contain, and deploys after the owner
approves the `docs` environment — so the live site is the latest release and lags `master`
between releases by design; a documentation fix reaches readers with the next release, not with
its merge. The pull-request check `build-docs.yml` is unaffected. `deploy/README.md` § *The
documentation site* carries the host side and the rollback;
`backend/test/unit/ci/docs-publish-workflow.test.ts` holds the trigger and the guards.

The procedure therefore does not change: publish, confirm the registry serves the versions, tag
the published commit. What changes is that the tag now has three visible effects beyond the ref
— the release page, the Discord post and the documentation site — and that the Discord webhook is repository configuration the owner adds once, as a secret and
never as a variable, because the URL alone lets its holder post to the channel. The instruments
are `backend/test/unit/ci/release-workflow.test.ts` and `release-notes.test.ts`.

Two things about `.changeset/config.json` that are load-bearing and look like boilerplate:

- **`privatePackages: { "version": true, "tag": false }`.** This bullet described a
  repository in which every package under `packages/` was `"private": true`; after the
  publication ruling of 2026-09-05 **none was**, D-267 made one private again
  (`create-endora-commerce`) and N3 made it public, so today it decides nothing and stays for the
  next private member. The measurement it records still holds for that state and is why it is
  written down at all. `@changesets/config@4` defaults
  `privatePackages` to `false`, which makes every changesets command skip every private
  package and report a cheerful nothing — including the CI gate. (This read *"skip all five"*,
  the private population on the day it was measured; which members are private today is the
  complement of the public list `--print-publish-scope` prints — see the last section.) `version: true` is what makes the tooling see
  them; `tag: false` keeps it from tagging things nobody publishes.
- **`ignore` matches package *names*, not paths.** It is glob-matched against
  `backend` / `admin` / `storefront` / `docs`, the names in those manifests. The
  `pnpm-workspace.yaml` globs decide only what is discovered as a workspace; they do not reach
  `ignore`, and `packages/*` written there would match nothing. A typo fails safe — the app
  stops being ignored and starts demanding changesets, loudly. **An over-broad pattern does
  not**: one entry reading `@endora-commerce/*` would exempt every module package at once,
  silently, and that is what `check:release-intent` refuses as `ignored-family-member`.

Neither bullet is enforced by being written here — both are `check:release-intent` findings,
in the `quality` job, on every pull request. They were written here and read by nothing until
feature 080's T043.

**Every package under `packages/` is public and `access` is `public`**, since the owner's
publication ruling of 2026-09-05 (D-208's consequence): four were already on the rehearsal
registry at `0.7.0` and every other member joined them in one commit, because `pnpm pack` rewrites
a `workspace:*` range to the sibling's **exact** version and a package left behind is every
dependent pinning a version the registry does not have. This paragraph read *"nothing is
published yet: every package is `"private": true` … `check:release-intent` goes red the moment
`private` comes off one"* — the direction has inverted, and the check now goes red the moment
`private` goes **on** one. Not publishing something is what takes a pull request that says so.
**How many members publish, and which, is not written here** (D-100): this paragraph used to
count them, and the count moves with every module package and every `"private"` flag. Ask the
program that decides it — `pnpm --filter backend exec tsx scripts/check-release-intent.ts
--print-publish-scope --publish-registry <registry>` prints the scope on stdout and, on stderr,
how many workspace members are public and which, the same invocation `publish.yml` uses to write
its `.npmrc`. Without `--publish-registry` it judges public npmjs, the default mode's own target,
so the bare `--print-publish-scope` answers too; a registry that is not public npmjs refuses the
unscoped `create-endora-commerce` with exit 2. **No member is
private by ruling any more.** D-267 kept `create-endora-commerce` private while the configured target was
GitLab's namespace-keyed endpoint, which cannot serve an unscoped name, and made the first npmjs
publish refuse while it held. `specs/137-open-source-launch/` N3 flipped it and made the scope rules
**target-aware**: `check:release-intent` judges the core's own target, public npmjs, which serves an
unscoped name from its default registry, so the exemption computes to nothing; a scoped name is
still judged as a GitLab namespace path on both targets, because a consumer that maps the scope to
the private registry reaches every free package through it; and a publish job that hands over a
registry which is not public npmjs gets that endpoint's judgement, refusing an unscoped member rather
than letting it fall through to npm's default registry. `publish.yml` hands its registry to
`--print-publish-scope` for the same reason.
The meta-package / supported-set question D-108 defers is still open, and so is the move to
public npmjs, which D-203 makes its own step. The longer guide, for the moment you are writing
the file, is `.changeset/README.md`.

