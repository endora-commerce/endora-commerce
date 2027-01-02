---
title: Upgrading an instance
description: Move an Endora Commerce instance and its storefront from one release to the next with one command — what it changes, what it leaves alone, what to restart, and what to do on an instance whose CLI predates the command.
sidebar_position: 4
---

import LatestRelease from '@site/src/components/LatestRelease';
import MovedAnchors from '@site/src/components/MovedAnchors';
import ReleaseUpgradeNotes from '@site/src/components/ReleaseUpgradeNotes';

# Upgrading an instance

Latest release: **<LatestRelease />**. What each release asks of an instance beyond the command
is in its own [release upgrade notes](#release-upgrade-notes).

An instance holds no copy of the platform: the platform, the admin shell and every module are
packages it depends on. Upgrading it means moving **every package of the release** to the new
version together, installing them, and running the instance's own `setup` — which generates,
builds, migrates and installs every module the instance declares. A module that is new in the
release is not one of them until you declare it: see
[Adding a module that is new in a release](#adding-a-new-module).

One command does all of that:

```bash
pnpm run upgrade             # to the latest release
pnpm run upgrade 0.102.0     # to a release you name
```

Run it in the instance's root directory. If the instance was created by a release whose CLI
has no `upgrade` command, see [Instances created before the command](#before-the-command).

## Do not use `pnpm update`

`pnpm update` looks like the obvious command and leaves the instance in a state that works
until it does not, while exiting with `0`:

- Your `package.json` pins the packages of the release **exactly**, so the tree installs the same
  thing on any day and only one copy of each. `pnpm update` never moves an exact pin, so in an
  instance created by a release after `0.101.x` it changes none of them. In one created by
  `0.101.x` or earlier only `@endora-commerce/contracts` is exact: `pnpm update` moves every
  other package and leaves that one behind, so two copies are installed and pnpm prints an
  *unmet peer* warning per module.
- Before `1.0.0`, a `^0.101.0` range stops below `0.102.0`, so `pnpm update` cannot reach the
  next minor release at all.
- It rewrites the ranges of your other dependencies — `"react": "^19"` becomes `"^19.3.0"` —
  and it never moves a package pnpm installed by itself as a peer, such as
  `@endora-commerce/page-builder-core`.

## Before you start

- **Commit**, so the upgrade is one diff you can read and revert: `package.json` in each member,
  `pnpm-lock.yaml` and the storefront's two files.
- **Back up the database.** `setup` runs the new release's migrations, and migrations do not run
  backwards. For the same reason the command refuses a version older than the one installed.
- **Stop the API and its queue consumers**, so nothing is serving requests while the schema
  changes.
- **Preview it** with `pnpm run upgrade --dry-run`: every range it would move, every lockfile
  entry it would drop and every command it would run. It writes and runs nothing.

## What it does

1. It checks everything first: that it runs in an instance, that the platform is installed,
   that the version exists, and that **every** release package your manifests declare is
   published at that version. Any problem is reported in one message, and nothing is written.
2. In every `package.json` of the instance — the root, `backend/`, `admin/` and `docs/` — and in
   the storefront beside it, it moves each package of the release to the new version. An exact
   pin stays exact and `^` stays `^`. No other line changes, except the ranges in step 3.
3. In the instance's root `package.json` it raises each `@mikro-orm/*` range, and
   the `ioredis` range, that is lower than the one the new platform declares. See
   [MikroORM and ioredis](#mikro-orm-and-ioredis).
4. In each `pnpm-lock.yaml` it drops the entries that name a package of the release at another
   version, so pnpm resolves them again — including the peers it installed by itself. It does the
   same for a third-party library that is older than the release needs. See
   [Libraries the release needs](#libraries-the-release-needs).
5. It runs `pnpm install --no-frozen-lockfile` and `pnpm run setup` in the instance, then the same
   install in the storefront. Each command is printed before it runs. The flag lets the command run
   in a pipeline too, where pnpm otherwise refuses to change `pnpm-lock.yaml`. The release you leave
   runs the command: from `0.118.x` or earlier, in a pipeline, type `CI=false pnpm run upgrade`.

Already at the version you asked for, it says so and changes nothing.

### MikroORM and ioredis {#mikro-orm-and-ioredis}

The instance declares `@mikro-orm/*` and `ioredis` in its root `package.json`, and the packages of
the release use the versions installed for it. From release `0.118.0` the command keeps them together. It is the CLI
of the release you are **leaving** that does this, so an upgrade from an older release still moves
these ranges by hand.

- The command reads from the registry what the new platform declares, and raises a lower range to
  it: `^6` becomes `^7.2.11`, an exact pin stays exact. Each change is in the output and in the
  dry run.
- A range that is already the same or newer stays as it is. A newer one is named in the output.
- A package of these that the platform does not declare is named and stays as it is.
- A range the command cannot compare — `>=6`, a tag, `file:` — stops the upgrade before anything is
  written. The message says which range to write instead.
- If the registry does not answer, the upgrade also stops before anything is written.

### Libraries the release needs {#libraries-the-release-needs}

A package of the release can need a library your instance never declared, such as `web-push`. pnpm
installs such a library by itself and then keeps its version, even when a new release needs a
later one. From release `0.119.0` the command takes care of that:

- **A library you did not declare** is installed again at the version the release needs. Each one
  is in the output and in the dry run, with the package that needs it.
- **A library one of your `package.json` files declares too low** stops the upgrade before anything
  is written. The message names the file, the range and the command that corrects it. The same goes
  for an entry in `overrides` or in a pnpm catalog that holds the library back.
- **A `pnpm-lock.yaml` written by pnpm 8 or older** stops the upgrade too, because it does not say which
  libraries are installed. Run `pnpm install` with pnpm 9 or later, which keeps the versions, and
  upgrade again.
- The installed libraries are checked once more after `pnpm install`, **before** the build and the
  migrations. If one is still too old, the upgrade stops there and the database is not changed.

The last check is made by the release you move **to**, so it also works in an upgrade from a release
older than `0.119.0`.

### What it leaves alone

- **Packages that are not part of the release.** Which packages belong to it is decided by the
  release itself, not by the `@endora-commerce/` scope, so a module versioned on its own outside
  the release, and every third-party package, keeps the range you wrote. Each scoped package it
  skips is named in the output. MikroORM and `ioredis` are the exception: see
  [above](#mikro-orm-and-ioredis).
- **A dependency that is not a version range** — `file:`, `link:`, `workspace:`, a tag. It is
  named, and kept.
- **The storefront's own files.** The storefront is your repository; only its release packages
  move. `--no-storefront` leaves it alone entirely, and `--storefront-dir <path>` names one that
  is not beside the instance. So a storefront keeps the source it was created with: when a
  release changes the storefront a new installation gets, yours gains that change only when you
  bring it over — see [Module blocks in an existing storefront](./upgrading-an-instance/0.103.0.md#storefront-block-renderers) for
  the one in `0.103.0`, [Upgrading to 0.104.0](./upgrading-an-instance/0.104.0.md) for the two in `0.104.0` and
  [Upgrading to 0.105.0](./upgrading-an-instance/0.105.0.md) for the ones in `0.105.0`.

## After it finishes

It ends by naming what to restart:

```bash
pnpm run start                                   # the API, and its queue consumers
pnpm run preview:admin                           # setup rebuilt the admin bundle
cd ../my-shop-storefront && pnpm run build && pnpm run start
```

Sign in and open **Modules** (`/platform/modules`) to check that the list loads.

If pnpm reports an *unmet peer* for a third-party package, see
[Libraries the release needs](#libraries-the-release-needs).

### Adding a module that is new in a release {#adding-a-new-module}

The upgrade moves the packages your instance already declares. A module that first appears in the
release is not among them, so after the upgrade it is neither installed nor listed on **Modules** —
unless a module the instance installed requires it: `setup`'s first step, `endora generate`,
declares and installs such a module itself. To have any other one, declare its package in the root `package.json` and run `setup`, in the root of the
instance:

```bash
pnpm add -w -E @endora-commerce/mod-<name>@<version>
pnpm run setup
```

`<version>` is the release the instance is on — the version `@endora-commerce/platform` has in the
root `package.json`. Then restart the API and the admin preview, as above: `setup` applied the
module's migrations, installed it and rebuilt the admin bundle.

Both flags matter:

- **`-w`** — the root of an instance is a workspace root, and the module list is its
  `dependencies`. Without the flag pnpm 9 refuses with `ERR_PNPM_ADDING_TO_ROOT`.
- **`-E` and the version** — every package of the release is pinned in that file at exactly one
  version. Without them pnpm writes a range, `^<version>`, for this one package, which an install
  that resolves it again may take to a later patch than the rest: the mixed set described under
  [An instance that is mixed from the start](#an-instance-that-is-mixed-from-the-start).
  `pnpm run upgrade` keeps an exact pin exact and a `^` a `^`, so a range written here stays a
  range.

Whether the module comes up switched on is the module's own declaration; the section for the
release that brings it says which.

## If a step fails

The command exits with that step's own exit code and prints what is left, as commands you can
type. The manifests already name the new version, so `pnpm run upgrade <version>` run again picks
up from the install. `pnpm run setup` on its own is always safe to run again.

## Release upgrade notes {#release-upgrade-notes}

Each release has a page of its own for what the command does not do: steps to take after it, and
changes operators, API clients, module and overlay authors and storefronts should know about.
Read the page of every release after the one the instance is on, up to and including the one you
move to, oldest first. Newest first:

<ReleaseUpgradeNotes />

The release pull request adds the next release's page, in English and Polish, beside the version
bump; the list above, the sidebar and the latest-release link in the navigation bar are read from
the pages on disk.

### Moved anchors {#moved-anchors}

Until every release had a page of its own, its notes were sections of this page. A link to one of
those sections still lands here, on the entry below that leads to its new place:

<MovedAnchors />

## Instances created before the command {#before-the-command}

The `upgrade` command is part of `@endora-commerce/cli`. An instance created by release
`0.101.x` or earlier has a CLI without it and no `upgrade` script. Install the CLI of the release
you are moving to, then run the command through it:

```bash
pnpm add -D -w @endora-commerce/cli@<version>
pnpm exec endora upgrade <version>
```

To have `pnpm run upgrade` from then on, add `"upgrade": "endora upgrade"` to the `scripts` in
your root `package.json`.

### Instances created with 0.100.x

Measured from `0.100.2` to `0.101.1`, the commands above upgrade the instance and fix what the
platform packages fixed: the **Modules** screen loads and `module:enable`, `module:disable` and
`module:uninstall` take effect. Three things are not package fixes and the upgrade does not
change them:

- Two files the `0.100.x` installer did not write — the `DEPLOYMENT` line in `.env` and the
  `@endora-commerce/contracts` dependency. See
  [Instances created with 0.100.2 or earlier](./create-your-first-module.md#older-instances).
- The `0.100.x` installer wrote no storefront outside a checkout of the repository. Create one
  with `endora new storefront` — see [The storefront](./getting-started.md#the-storefront).
- The `0.100.x` installer did not move a port that was already taken, so check that `.env`
  does not point at another stack's database before you run anything.

### Instances created before 0.102.0 {#puck-rename}

Release `0.102.0` moved the page builder from `@measured/puck` to `@puckeditor/core` — Puck
renamed its package at 0.21 — and the upgrade does not rename it in your files. After
`pnpm run upgrade` finishes, replace `"@measured/puck"` with `"@puckeditor/core": "^0.23.0"` in
every `package.json` that declares it (the instance's root and the storefront's), and in your own
files — the storefront's `app/`, `components/` and `test/`, and anything of yours under
`admin/src` or an overlay module — change the imports `'@measured/puck'` to `'@puckeditor/core'`
and `'@measured/puck/puck.css'` to `'@puckeditor/core/puck.css'`.
`grep -rl "@measured/puck" --exclude-dir=node_modules .` in each tree finds them. Then run
`pnpm install` in both. Left as it is, the storefront's `pnpm run build` fails type-checking.
Stored pages, blocks and templates need no change.

## An instance that is mixed from the start

The installer of `0.101.x` or earlier wrote every package of the release with a `^` except
`@endora-commerce/contracts`. Run after a newer patch was published, it installed that patch of
every package except `@endora-commerce/contracts`, which stayed at the older one; the install
prints *unmet peer @endora-commerce/contracts* once per module. `pnpm run upgrade` — or, before
the command, the two commands above — puts every package on one version. Later installers write
every package of the release at exactly the version you install, so a new instance is never
mixed.

## Without the CLI

What the command does can be done by hand: in every `package.json` of the instance and the
storefront, set each `@endora-commerce/*` package that is part of the release to the new
version, keeping `^` and exact pins as they are; delete `pnpm-lock.yaml` and run `pnpm install`
(which also moves your other dependencies within their ranges); then run `pnpm run setup`, and
`pnpm install` in the storefront.
