#!/usr/bin/env bash
# check-paid-admin-layers — the four paid PIM modules' admin layers type-check
# and build against this checkout's **built** packages.
#
# `specs/193-admin-form-extensions/` FR-126 and invariant P-3
# (`contracts/product-editor-adoption.md` §2): every catalog merge request of
# the product editor's adoption (WP-P1 to WP-P7) must keep `pim_akeneo`,
# `pim_ergonode`, `pim_pimcore` and `pim_unopim` compiling. Their admin layers
# mount `product.editor.field.after` and consume `@endora-commerce/admin-kit`
# and `@endora-commerce/contracts`, and they live in a private sibling checkout,
# `../paid-modules`, which no CI runner of this repository has.
#
# What it does, for each module: copy the module's `package.json`,
# `tsconfig*.json`, `src/` and `i18n/` (and the repository's
# `tsconfig.base.json`) into a scratch directory, give that copy the module's
# own installed `node_modules` with every `@endora-commerce/*` package swapped
# for this checkout's — so it resolves, through its `exports`, at the `dist`
# that `pnpm run build:packages` emitted — then run the module's own
# admin-layer program, `tsc -p tsconfig.ui.json`. That program has `noEmitOnError`, so one run is the
# typecheck and the build: it emits only when it type-checks.
#
# **Read-only.** Nothing is ever written under `../paid-modules`: the copy, the
# links and the emitted `dist` are in a `mktemp -d` directory removed on exit.
#
# Exit codes:
#   0 — every layer type-checks and builds; or `../paid-modules` is absent, in
#       which case a notice says so and nothing was checked (local and
#       in no CI job, D-300.39: the merge request records the run).
#   1 — at least one layer does not type-check or build.
#   2 — the run could not see what it judges (a vacuous pass refused): the
#       checkout is present and a PIM module, its admin layer or its program is
#       missing; or a package a layer depends on is not built here; or no `tsc`.
#
# Usage: bash scripts/check-paid-admin-layers.sh
#   PAID_MODULES_DIR       the paid-modules checkout (default: <repo>/../paid-modules)
#   ENDORA_PACKAGES_ROOT   the checkout whose built packages are linked (default: <repo>)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGES_ROOT="${ENDORA_PACKAGES_ROOT:-$REPO_ROOT}"
PAID_DIR="${PAID_MODULES_DIR:-$REPO_ROOT/../paid-modules}"
MODULES=(pim_akeneo pim_ergonode pim_pimcore pim_unopim)
PREFIX='[paid-admin-layers]'

if [ ! -d "$PAID_DIR" ]; then
  echo "$PREFIX notice: no paid-modules checkout at $PAID_DIR — nothing checked (FR-126 is local: run it where the checkout is, and record the run in the merge request)."
  exit 0
fi
PAID_DIR="$(cd "$PAID_DIR" && pwd)"

refuse() {
  # A vacuous pass refused: exit 2, never 0, when the population is not there.
  echo "$PREFIX $1" >&2
  exit 2
}

TSC="$PACKAGES_ROOT/node_modules/.bin/tsc"
[ -x "$TSC" ] || refuse "no tsc at $TSC — run pnpm install in $PACKAGES_ROOT."
[ -f "$PAID_DIR/tsconfig.base.json" ] || refuse "$PAID_DIR has no tsconfig.base.json — not a paid-modules checkout."
for module in "${MODULES[@]}"; do
  dir="$PAID_DIR/modules/$module"
  [ -f "$dir/package.json" ] || refuse "$module: no package at $dir."
  [ -d "$dir/src/admin" ] || refuse "$module: no admin layer at $dir/src/admin."
  [ -f "$dir/tsconfig.ui.json" ] || refuse "$module: no admin-layer program at $dir/tsconfig.ui.json."
done

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/paid-admin-layers.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT

# The copy's `node_modules`: the module's own install in the paid-modules
# checkout — the versions of zod, React and every type package it is built
# with, and the dependencies its installed `@endora-commerce/*` packages carry
# beside them, all linked — with each `@endora-commerce/*` package replaced by
# this checkout's: its `package.json` (the `exports` map) and the declarations
# of its `dist`, copied in place. A copy rather than a link, so a declaration
# in it resolves its own imports from the copy's `node_modules`, as it would in
# a paid-modules install of the next release, while the linked third-party
# packages keep resolving theirs in pnpm's store. A dependency this checkout's
# packages gained since the paid-modules install is not there; `skipLibCheck`
# reads its types as `any` rather than failing on it.
#
# Writes only under the copy. Prints a refusal and exits 2 when a package the
# module depends on is not a package of this checkout, or is not built.
link_dependencies() {
  node - "$PACKAGES_ROOT" "$1" "$2" <<'NODE'
const { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync } = require('node:fs');
const { dirname, join } = require('node:path');
const [root, sourceDir, copyDir] = process.argv.slice(2);
const refuse = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};

const workspace = new Map();
for (const parent of ['packages', 'packages/modules']) {
  const base = join(root, parent);
  if (!existsSync(base)) continue;
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const manifest = join(base, entry.name, 'package.json');
    if (!entry.isDirectory() || !existsSync(manifest)) continue;
    const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (typeof name === 'string') workspace.set(name, join(base, entry.name));
  }
}

const pkg = JSON.parse(readFileSync(join(sourceDir, 'package.json'), 'utf8'));
const declared = [
  ...new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]),
].sort();
const installed = join(sourceDir, 'node_modules');
const ours = (name) => name.startsWith('@endora-commerce/');

/** name → a directory to link, or `null` for a shim of this checkout's package. */
const plan = new Map();
const entriesOf = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.name.startsWith('@') && entry.isDirectory()
      ? readdirSync(join(dir, entry.name)).map((child) => `${entry.name}/${child}`)
      : entry.name.startsWith('.') ? [] : [entry.name],
  );

for (const name of declared) {
  if (ours(name)) {
    const dir = workspace.get(name);
    if (dir === undefined) refuse(`${name} is not a package of ${root}.`);
    if (!existsSync(join(dir, 'dist'))) refuse(`${name} is not built (${join(dir, 'dist')} is missing) — run pnpm run build:packages first.`);
    plan.set(name, null);
    // The dependencies the installed release carries beside it (pnpm's layout).
    const at = join(installed, name);
    if (!existsSync(at)) continue;
    const siblings = dirname(dirname(realpathSync(at)));
    for (const sibling of entriesOf(siblings)) {
      if (plan.has(sibling)) continue;
      if (ours(sibling)) {
        if (workspace.has(sibling) && existsSync(join(workspace.get(sibling), 'dist'))) plan.set(sibling, null);
      } else {
        plan.set(sibling, realpathSync(join(siblings, sibling)));
      }
    }
  } else if (existsSync(join(installed, name, 'package.json'))) {
    plan.set(name, realpathSync(join(installed, name)));
  }
  // A runtime the module did not install for itself is not needed to compile its admin layer.
}

for (const [name, target] of plan) {
  const at = join(copyDir, 'node_modules', name);
  if (existsSync(at)) continue;
  mkdirSync(dirname(at), { recursive: true });
  if (target !== null) {
    symlinkSync(target, at);
    continue;
  }
  // The declarations and the JSON a package publishes; no sources, no `node_modules`.
  const dir = workspace.get(name);
  mkdirSync(at);
  for (const entry of readdirSync(dir)) {
    if (['node_modules', 'src', 'test'].includes(entry) || entry.startsWith('.')) continue;
    cpSync(join(dir, entry), join(at, entry), {
      recursive: true,
      filter: (path) => statSync(path).isDirectory() || /\.(d\.ts|d\.mts|json)$/.test(path),
    });
  }
}
NODE
}

cp "$PAID_DIR/tsconfig.base.json" "$SCRATCH/tsconfig.base.json"
for module in "${MODULES[@]}"; do
  source_dir="$PAID_DIR/modules/$module"
  copy="$SCRATCH/modules/$module"
  mkdir -p "$copy"
  cp "$source_dir/package.json" "$copy/"
  cp "$source_dir"/tsconfig*.json "$copy/"
  cp -R "$source_dir/src" "$copy/src"
  if [ -d "$source_dir/i18n" ]; then cp -R "$source_dir/i18n" "$copy/i18n"; fi
  link_dependencies "$source_dir" "$copy" || refuse "$module: its dependencies could not be linked (above)."
done

# The four programs are independent: run them side by side, report them in order.
for module in "${MODULES[@]}"; do
  (
    cd "$SCRATCH/modules/$module"
    status=0
    "$TSC" -p tsconfig.ui.json > "$SCRATCH/$module.log" 2>&1 || status=$?
    echo "$status" > "$SCRATCH/$module.status"
  ) &
done
wait

failed=()
for module in "${MODULES[@]}"; do
  copy="$SCRATCH/modules/$module"
  if [ "$(cat "$SCRATCH/$module.status")" = 0 ]; then
    files="$(find "$copy/dist" -type f -name '*.js' 2>/dev/null | wc -l | tr -d ' ')"
    echo "$PREFIX $module: admin layer type-checks and builds ($files files emitted)."
  else
    echo "$PREFIX $module: admin layer does not type-check or build against $PACKAGES_ROOT:" >&2
    sed "s|$SCRATCH/modules/|../paid-modules/modules/|g" "$SCRATCH/$module.log" >&2
    failed+=("$module")
  fi
done

if [ "${#failed[@]}" -gt 0 ]; then
  echo "$PREFIX FAIL: ${failed[*]} — ${#failed[@]} of ${#MODULES[@]} PIM admin layers (FR-126)." >&2
  exit 1
fi
echo "$PREFIX OK: ${#MODULES[@]} of ${#MODULES[@]} PIM admin layers type-check and build against the built packages (paid-modules $(git -C "$PAID_DIR" rev-parse --short HEAD 2>/dev/null || echo 'not a git checkout'))."
