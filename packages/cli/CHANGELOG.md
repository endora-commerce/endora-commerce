# @endora-commerce/cli

## 0.118.1

### Patch Changes

- @endora-commerce/contracts@0.118.1

## 0.118.0

### Minor Changes

- bf8f9f4: **Breaking.** For the author of a module package: `endora check` fails when the package declares a side table (`extends`) on an Organization or a Project and nothing says what a merge does with its key, whatever the key is called. Declare it in `merge.participates` of the manifest.

  For an instance: `endora generate` prints a warning for each Organization or Project reference of its overlay modules that nothing declares, with the declaration to write. It still exits 0, so no build of a shop fails (#1984).

- 126fb27: `endora upgrade` raises the `@mikro-orm/*` and `ioredis` ranges in the instance's root `package.json` to what the target platform declares, before it installs (#2042). Until now they stayed behind when a release moved one of them to a new major version: the upgrade then failed in `tsc`, or left two copies installed. The plan and `--dry-run` list each change. A range that is the same or newer stays, a package the platform does not declare is named and stays, and a range the command cannot compare stops the upgrade before anything is written, as does a registry that does not answer.

  The CLI of the release being left does this, so it works for upgrades that start from this release or a later one.

- f91e9f7: **Breaking.** For the author of a module package: `endora check` runs the new rule `check:module-layers` and fails when a file of the admin layer (`src/admin/`, `src/admin-ui/`) imports the backend layer (`src/backend/`), or the reverse, tests included, whether by a relative path, by the package's own name, as a type, through `import()` or through `vi.mock`. It also fails when a file of a neutral layer (`src/document/`, `src/neutral/`) imports anything but pure code of its own layer, the package's own JSON and `@endora-commerce/contracts`, or names an import path that is not a string. Move a test to the layer that runs the code it tests, or move code that both layers run into `src/neutral/` (#2745).
- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 60db89e: **Breaking.** For the author of a module package: `endora check` runs the new rule `check:entity-null-comparisons` and fails when a property declared in an `*.entity.ts` is compared with `=== null` or `!== null`. A column that is NULL in the database is `undefined` on a loaded entity, so such a comparison never sees it. Write `== null` or `!= null`, read the property as `?? null`, or test it for `undefined` in the same condition. The rule reads types, so the package's dependencies have to be installed; it takes a few seconds (#3257).
- 1cd3bc8: `check:action-route-permissions` accepts an action whose `requiredPermission` is a list of codes. Each code in the list must open the action's route on its own, otherwise the action is reported as `mismatched`. The module reference page shows such an action as "one of" its codes, and the module scaffolder writes the list form (#3451).
- b5bf885: The number of database connections one backend process may open is a setting of the deployment: `DATABASE_POOL_MAX`, 10 when it is empty, as before. Multiply it by the number of backend processes and keep the result below `max_connections` of PostgreSQL. A `compose.prod.yml` made before 0.118.0 has to pass the variable to the backend container: add `DATABASE_POOL_MAX: ${DATABASE_POOL_MAX:-}` beside `BACKEND_RATE_LIMIT_MAX`.
- b53ecc8: **Breaking.** For the author of a module package: `endora check` runs the new rule `check:query-builder-scope` and fails when `em.createQueryBuilder(Entity)` over an entity with a tenant filter does not take the filters. MikroORM applies them to `em.find*` by itself, but to a query builder only on request. Write `await qb.applyFilters()` before the statement runs. Where a statement is meant to go through every organization, such as a worker's sweep, write `// unfiltered-query-builder: <what the statement is for>` above it. An entity of another package counts as one with a filter.

### Patch Changes

- 2fadba3: A test in an instance can load `backend/test/entities.generated.ts` when an overlay module owns a table. The root `tsconfig.json` that `endora new instance` writes sets `experimentalDecorators`, which is where vitest takes it from for the code under `apps/`. `endora upgrade` adds the line to an existing instance's root `tsconfig.json` and leaves the rest of the file as it is. A file that sets it to `false`, or has no `compilerOptions` to add it to, is reported and not changed.

  The admin's build does not read that file, so its bundle is unchanged.

- 75cbf5e: `endora generate` removes the admin registry of a deployment that no longer exists: `admin/src/deployments/<deployment>.generated.ts`, once `apps/<deployment>/` is gone. It names each file it removes, and `--dry-run` only names them. A file it did not write itself stays, whatever its name.

  An overlay manifest that the palette check cannot read fails `endora generate`, and with it the admin's build, only in a deployment that ships an admin screen. In a deployment without one it is a warning.

- 18f7600: `endora new storefront` also writes the tests of `llms.txt` and `robots.txt`, with the helper they use. It no longer leaves out any test of the reference storefront; from a published CLI only the screenshot baselines are left out, as its output says.
- 8440cff: `endora check` lists `check:route-requests`, the rule that a route names the schema it reads its body and its query with (#3432). It does not run over a single package yet.
- db22615: `endora check` names the new repository check `check:setting-upgrade` and says why it does not apply to a module package: it compares the settings the platform declares with those of the repository's last release tag (#3482).
- cc74e7a: The port checks read each source file once instead of up to three times, so they finish sooner. What they report does not change.
- 007c233: The role editor no longer steers a read-only quote request role away from `rfqs:see_all`, and says
  when ticking a quote request code hides every product (#3238).

  - A permission declaration may carry `requiresAnyOf`: groups of codes of which a role holding the
    permission needs one each. `GET /api/v1/admin/permissions` returns it, `missingPermissionRequirements`
    advises the first offered code of a group the role holds none of, the role editor says on the
    permission's row that it needs one of them, and the module reference lists it under _Also needs_.
  - `rfqs:see_all` needs `rfqs:read` or `rfqs:handle`, where it needed `rfqs:handle`. A role holding
    `rfqs:read` and `rfqs:see_all` is advised nothing; a role holding `rfqs:see_all` alone is advised
    `rfqs:read`.
  - The role editor hosts a new read-only zone, `admin_users.roles.editor.permissions`, beside its
    permission list, with the codes the role holds before it is saved (`AdminRolePermissionsZoneProps`).
    Product visibility rules uses it to say, while `rfqs:read` or `rfqs:handle` is ticked, that a role
    not mapped there sees no products.

- e3111a3: The storefront reference moves `next` to 15.5.31.
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [bf8f9f4]
- Updated dependencies [16ce667]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
- Updated dependencies [485b5cb]
- Updated dependencies [3fbd7d0]
- Updated dependencies [5dc86af]
- Updated dependencies [3bd8666]
- Updated dependencies [57bfb3d]
- Updated dependencies [a4b5bfe]
- Updated dependencies [cbf8f61]
- Updated dependencies [b804746]
- Updated dependencies [02ea9ae]
- Updated dependencies [65a48a9]
- Updated dependencies [179b5a8]
- Updated dependencies [dff033e]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [a3e3b4d]
- Updated dependencies [442f3fd]
- Updated dependencies [ae21e58]
- Updated dependencies [da2268d]
- Updated dependencies [9af5841]
- Updated dependencies [1db1070]
- Updated dependencies [4196b7b]
- Updated dependencies [00f2d65]
- Updated dependencies [c3f2714]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [711c615]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [1db4c9b]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [fa139d3]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [7c930a2]
- Updated dependencies [88be8e6]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [dd161dd]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
- Updated dependencies [7069578]
- Updated dependencies [f4d4643]
- Updated dependencies [59253be]
- Updated dependencies [ef8991f]
- Updated dependencies [6052e83]
- Updated dependencies [dd308c9]
- Updated dependencies [705d295]
- Updated dependencies [8f93222]
- Updated dependencies [850941a]
- Updated dependencies [974f6fd]
- Updated dependencies [2e3eea7]
- Updated dependencies [850941a]
- Updated dependencies [39685e7]
- Updated dependencies [ef03383]
- Updated dependencies [1ec84f0]
- Updated dependencies [53de46f]
- Updated dependencies [180a4cd]
- Updated dependencies [c237dff]
- Updated dependencies [d95825c]
- Updated dependencies [e4a91f0]
- Updated dependencies [3728817]
- Updated dependencies [0612654]
- Updated dependencies [563a5a6]
- Updated dependencies [5575762]
- Updated dependencies [5a41cdd]
- Updated dependencies [94684fb]
- Updated dependencies [760094a]
- Updated dependencies [343da23]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [c7bf6fa]
- Updated dependencies [2c5e076]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [c99c368]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [b6755ca]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [38a4e8b]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/contracts@0.118.0

## 0.117.0

### Minor Changes

- f4367cd: `BACKEND_RATE_LIMIT_MAX` and `BACKEND_RATE_LIMIT_DISABLED` now work on every instance. They were documented, but an instance made with `endora new instance` did not read them, so its limit was always 1000 requests a minute from one client address.

  - `@endora-commerce/platform`: `buildServer` reads both variables itself when its caller passes neither `rateLimitMax` nor `disableRateLimit`; a passed option still wins. An instance needs no change in its own code. An unset or empty limit stays 1000. A limit that is not a positive whole number is reported by a warning at start, and 1000 applies. `true` and `1` switch the limiter off, as before; any other value except `false` and `0` is reported and leaves it on.
  - `@endora-commerce/cli`: the `compose.prod.yml` and `.env.prod.example` of a new instance carry `BACKEND_RATE_LIMIT_MAX`.

  An instance that already sets one of the variables gets it applied from this release on: check the value before the upgrade. All pages the storefront renders count as one client, so a shop with much traffic sets a higher limit; the deployment checklist says how to pick it.

- c1e2851: The storefront that `create` scaffolds now serves the sitemap that the backend builds, so it no longer renders one of its own.

  - `/sitemap.xml` is a sitemap index. It names the storefront's fixed pages (`sitemap-pages.xml`) and every file the backend's manifest (`GET /api/v1/storefront/seo/sitemap`) lists for the channel.
  - `/sitemap-<type>-<n>.xml` and `/sitemap-pages.xml` are streamed from the backend and revalidated by `ETag`.
  - A channel that is closed, set to `noindex`, or has no configured storefront address answers `404` at both addresses. A sitemap still being built answers `503` with `Retry-After: 120`. A sitemap asked for on a host other than the channel's configured one answers `503`.
  - `robots.txt` and `llms.txt` name the sitemap the backend advertises for the channel, and name none when it advertises none or SEO is switched off.
  - The search page now declares `noindex, follow` with no canonical, and is no longer listed in the sitemap or in `llms.txt`.

  A custom storefront (ruling OQ-2) can serve the same sitemap in one of two ways:

  - render the index from `GET /api/v1/storefront/seo/sitemap` and proxy `GET /api/v1/storefront/seo/sitemap/files/:name` and `GET /api/v1/storefront/seo/sitemap/pages`, as the reference storefront does, or
  - keep proxying `GET /api/v1/catalog/sitemap.xml` as its `/sitemap.xml`, which now answers an index rather than a flat sitemap, and also serve `/sitemap-<type>-<n>.xml` at the host root by proxying the files route.

  A storefront scaffolded before this release keeps serving its own `app/sitemap.ts` until it adopts the new routes. That sitemap keeps the 5 000-product cap and has no redirect filter, and it is still served with SEO switched off. The upgrade note for this release lists the files to delete, copy and edit, in its section on storefronts scaffolded before this release.

### Patch Changes

- 467d12a: The channel-resolution rule no longer reports `X-Sales-Channel` named as the value of a `Vary` header a response sets (`reply.header('Vary', 'X-Sales-Channel')` or `.setHeader('Vary', …)`): that tells caches the response differs per channel and reads nothing. The name as the value of any other header, as a header name, or anywhere else is reported as before.
- 3ec0362: The content policy in the generated `deploy/Dockerfile.admin` no longer names `https://rsms.me` in `style-src` and `font-src`: no screen of the panel loads from it any more (#3069).
- 646d976: A storefront container that restarts no longer shows prices, products or pages as they were before a recent change (issue #3081). The storefront's supervisor, `scripts/supervise.mjs`, empties `.next/cache/fetch-cache` before it starts the server; `endora new storefront` writes the new script. A storefront created earlier has to take the file over, as the 0.117.0 upgrade note says.
- 394b053: When `endora install --demo` cannot seed the demo data, its closing summary says so and names the command that runs the step again. It used to end with "Demo data was seeded" although the step had failed.
- ecd6d55: `endora new module`, run inside an instance, lists `pnpm -C backend run build` before `pnpm run module:install`. Every `module:*` command refuses an overlay module that was never compiled, so the first command the scaffold used to print always stopped with exit code 65. The step that translates `i18n/pl.json` now comes before the build too, because the build is what copies the translations to where the installation reads them. That refusal now names the same command, in place of `pnpm run build`: the root build goes on to the admin and stops there while `divergence.ts` has no reason for the port or the screen a new module adds.
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [1a96c2f]
  - @endora-commerce/contracts@0.117.0

## 0.116.0

### Minor Changes

- 75cf8fb: `check:command-coverage` (and `endora check` over a module package) no longer counts an audit row written by hand as coverage for a write. Every unit that writes an audit entry by hand — `auditLog.record(...)`, `recordAuditFromContext(...)`, a `.audit` recorder, or a helper that calls one of them — is reported with the new finding kind `hand-written-audit`, whether or not the unit also writes; that includes a route that runs a Command through a port and then writes a second row. `FindingKind` in `@endora-commerce/cli/rules/command-coverage.js` gains the member. Run the write as a Command. A row about a different object, written on a Command's own transaction, takes a `command-coverage-ignore: <reason>` where it is written; a caller of a marked helper is not reported, and an audit row now counts as a write for the stale-marker sweep.
- 0493170: `@endora-commerce/cli` depends on `typescript` `^6.0.3` (was `^5.9.3`), and that is the range
  `endora new instance` writes as a new instance's root `typescript` devDependency, so a generated
  instance now needs TypeScript 6.0.3 or a later 6.x. The rendered files follow TypeScript 6:

  - `endora new instance` writes `admin/tsconfig.json` without `baseUrl`, which TypeScript 6
    deprecates (TS5101). Every `paths` target there starts with `./`, so resolution is unchanged.
    `tsconfig.json`, `backend/tsconfig.json` and `backend/tsconfig.apps.json` are unchanged.
  - `endora upgrade` recognises the `admin/tsconfig.json` that 0.113.0, 0.114.0 and 0.115.0 rendered
    and moves an unedited one to the new rendering; an edited one is reported, as before. It does not
    change an instance's `typescript` range.
  - `endora new module` writes `outDir` in `tsconfig.build.json` and `tsconfig.ui.json`, beside
    `rootDir`, and no longer in the no-emit `tsconfig.json`. With `outDir` there, TypeScript 6
    defaults `rootDir` to the package directory and reports every sibling source the `paths` block
    reaches as TS6059.
  - `endora new storefront` copies the reference storefront's `stylesheets.d.ts` (`declare module
'*.css';`, listed in its `tsconfig.json` `include`). TypeScript 6 checks side-effect imports, and
    Next.js declares `*.module.css` only, so without it `app/globals.css` and
    `@endora-commerce/cms-components/styles.css` are TS2882. Its `package.json` declares
    `typescript` `^6.0.3`.

  An existing instance keeps its own `typescript` range until the operator moves it; the upgrade
  notes for 0.116.0 list the steps.

- 14b2e2e: `endora new instance` renders production compose examples that need a database password and a
  Redis password before they start. In `deploy/compose.prod.yml` and
  `deploy/three-host/compose.backend.yml`, `POSTGRES_PASSWORD` is now a required
  `${POSTGRES_PASSWORD:?…}` expansion, so `docker compose` stops with a message naming it while it
  is unset or empty, where it used to interpolate an empty value with a warning. Redis now starts
  with `--requirepass` from a new required `REDIS_PASSWORD`. The backend's `REDIS_URL` is
  `redis://:${REDIS_PASSWORD}@redis:6379`, and the Redis healthcheck authenticates through
  `REDISCLI_AUTH`.

  The matching `.env.example` files leave `POSTGRES_PASSWORD` and the new `REDIS_PASSWORD` empty
  instead of carrying a placeholder. Each comes with how to generate it: `openssl rand -hex 32`,
  hex because the value goes unescaped into `DATABASE_URL` and `REDIS_URL`.

  `compose.dev.yml` is unchanged. Its values keep their inline defaults, and its Redis takes no
  password. Instances scaffolded earlier keep their own files: `endora upgrade` does not rewrite
  `deploy/`. To adopt the change there, add a `REDIS_PASSWORD` to the deployment's `.env` and apply
  the same edits to the compose file.

### Patch Changes

- 7f01858: `endora upgrade` rewrites the admin wiring files — `admin/src/main.tsx`, `admin/vite.config.ts` and `admin/tsconfig.json` — together or not at all. While one of them is edited, none is rewritten, and each file held back is reported with the edited file that holds it. Before, `main.tsx` was rewritten beside an edited `vite.config.ts` and imported an alias only the new `vite.config.ts` provides, which left the admin build unable to resolve it.
- 2d99c86: The divergence report `endora generate` writes (`deriveSeamSites` and `deriveDivergence` in `@endora-commerce/cli/lib/divergence.js`) reads a `di` taken off the module context — `const { di } = ctx`, `const { di: kernel } = ctx`, `const d = ctx.di`, and a `const` copy of one of those — as `ctx.di`, so a `decorate`, `register` or `providePort` call written on one is a site and an entry. A decoration of `commandBus`, `auditLogService`, `eventBus` or `emFactory` written that way is now the `deprecated-decoration` error, as the `ctx.di.decorate(...)` form already was. That finding is raised once per overlay module and registration, however many calls decorate it, where it was raised once per call.
- f580898: The header of `@endora-commerce/cli/rules/command-coverage.js` names a third kind of row a `command-coverage-ignore` may document: a refusal or access event with no data change beyond session or last-used bookkeeping, recorded where it is decided. The hint of a `hand-written-audit` finding of `check:command-coverage` (and of `endora check` over a module package) now says there are three such kinds, none of them a write's own entry, and still points at that header. What the check reports is unchanged.
- 04556a3: The `hand-written-audit` finding of `check:command-coverage` (and `endora check` over a module package) now ends its hint by pointing at the header of `packages/cli/src/rules/command-coverage.ts`, which lists the rows that may take a `command-coverage-ignore`, instead of naming only a row about a different object.
- db25044: `endora generate` now gives an instance's divergence analysis what the installed module packages'
  manifests declare. Before, an overlay module that contributed to a core policy point
  (`policyContributions` with `ctx.policyParticipants`) failed `generate`, and so the admin build,
  with `[unowned-policy-point] … which no manifest in the tree declares`, although the composed
  instance evaluates the participant.

  - Each installed package's manifest is imported through its `.` export, as palette coverage and
    the admin forms already do. Four maps are built from it: the declared policy points with their
    combiners, the core modules (a package whose name and module id are in this CLI's release
    index, the boot's `core` origin), the hookable actions and the field sets. An overlay
    participation is recorded as a `policy-participant` entry owned by the point's module, and a
    `command-hook` or `form-override` entry now names the module that declares its subject instead
    of `null`. A manifest that cannot be imported stops `generate` with exit 2 and names the package.
  - `readDivergenceDeclaration` (`@endora-commerce/cli/lib/divergence-artefacts.js`) reads
    `policyParticipantGrants`, which it dropped before. Grants are recorded, and a grant naming a core
    module is `policy-grant-not-a-package`. `formOverrideGrants` and `policyParticipantGrants` share
    one reader and a new `GrantTable` type.
  - `INSTANCE_BOUNDARY_NOTES` no longer lists the hooked action's owner or the overridden field
    set's owner as unrecorded, because an instance report now records both.

- 913eeb5: `endora upgrade` now reports a file it wrote because the instance had none, such as the root `.dockerignore` or `backend/tsconfig.apps.json`, as "written — there was none". It no longer reports such a file as "brought to this release's rendering", which read as if an existing file had been replaced. An existing `.dockerignore` is still left as it is and not reported.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [457f2e0]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [ef7551b]
- Updated dependencies [b36560d]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [2858fe7]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [18e5e64]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0

## 0.115.0

### Minor Changes

- 42836c0: The deployment files `endora new instance` writes hand the backend `MAIL_DRIVER` beside `SMTP_URL`, with an empty line in the `.env.example`. The sentence for an empty `SMTP_URL` no longer promises a console mailer: a production backend with neither `SMTP_URL` nor `MAIL_DRIVER=console` refuses to boot.
- bd76539: The admin-forms analysis reads a slot anchored to a contributed record tab
  (`specs/197-universal-record-tabs/` FR-050, FR-053): `FormsSlotAnchor` gains `{ tab, position }`,
  `FormsLayer` gains `recordTabs` (the layer's `zones` read as literal zone and tab id), and
  `AdminFormsInput` an optional `recordTabHosts`. A new refusal, `unknown-anchor-tab`, reports a slot
  anchored on a tab its own module does not contribute, or on a form the tab's host does not list in
  `RECORD_TAB_HOSTS[…].slotForms`; a tab anchor at `before`/`after` is `position-anchor-mismatch`.
- 427d4e2: **The Node.js floor is 22.22.2** (issue #2326): every package's `engines.node` moves from
  `>=22.18.0` to `>=22.22.2`, so a deployment on Node.js 22.18 to 22.22.1 has to move to 22.22.2 or
  later before it takes this release. The admin and storefront
  test environment moved to jsdom 31, which supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`,
  and CI now runs on 22.22.2; the floor states the oldest release that is tested. No exported API
  changes with it.

  `@endora-commerce/cli` and `create-endora-commerce`: the installer refuses to start on a Node.js
  older than 22.22.2, and the root `package.json` that the installer and `endora new` write declares
  `engines.node` `>=22.22.2`. An existing instance raises its own root `engines.node` by hand;
  `endora upgrade` does not rewrite it. The upgrade notes for 0.115.0 list the steps.

- 7ff9605: The deployment examples `endora new` writes send response headers. `deploy/Dockerfile.admin` serves
  the admin bundle with `Content-Security-Policy` (scripts from the admin's own origin only, the API
  origin the bundle was built against filled in at image build, `frame-ancestors 'none'`),
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: strict-origin-when-cross-origin`. `deploy/nginx.example.conf` and
  `deploy/nginx.paths.example.conf` send `Strict-Transport-Security: max-age=31536000` from every
  `server` block, on HTTPS connections only, through a `map` on `$https`. Files an existing instance
  was created with are not rewritten; the 0.115.0 upgrade notes show the lines to copy.
- 6f75231: The deployment files `endora new instance` writes describe `NEWSLETTER_TOKEN_SECRET` as required in production: the backend refuses to boot without it, or on a value under 32 bytes, rather than signing newsletter links with the session key.

  They also hand the storefront service `STOREFRONT_COOKIE_SECRET`, the storefront's own key for its sealed second-factor enrolment cookies, with an empty example and `openssl rand -hex 32` beside it; no other service receives it. `endora new storefront` generates a value for it into the storefront's `.env`, as it does for every generable secret the storefront declares.

- e051499: `@endora-commerce/cli/rules/action-route-permissions.js` adds `findPromptTools`, `comparePromptTools` and `analysePromptTools`: a prompt-assistant tool's `requiredPermission` must be sufficient for a route of the tool's own module of the same kind — a GET for a resolver, a write verb for a mutation. Findings are `prompt-tool-mismatched`, `prompt-tool-unreadable` and `prompt-tool-unresolvable`.

### Patch Changes

- 07a4b2d: `STOREFRONT_DOMAIN` now also feeds the admin image build as `VITE_STOREFRONT_BASE_URL`, so deployed admin storefront links and e-mail preview use the shop origin instead of falling back to `http://localhost:3000`.
- 2384c6a: `endora new module --help` and the instance README say what an overlay module can take after spec 190: `--ports`, `--admin`, `--action` and `--entities`. They no longer claim an overlay refuses an admin screen or a published port, and `--ports` names both the package `./ports` form and the overlay `ports.ts` + `providePort` form.
- a05d1bf: The `docs/docusaurus.config.js` that `endora new instance` writes sets `onBrokenMarkdownLinks` under `markdown.hooks` instead of at the top level, where Docusaurus 3.9+ deprecates it and prints a warning on every documentation build. The value (`'warn'`) is unchanged.
- 5026b7c: `check:entry-presence` and `check:entry-scope` no longer treat module `src/admin/**` sources as backend entry points, so a browser `setInterval` in an admin `.ts` hook is not reported as missing `isPresent` / platform scope.
- dbb2ee7: The deployment examples `endora new instance` writes give the admin a smaller build context, and run nginx unprivileged. `deploy/Dockerfile.admin` copies `admin/` and `apps/` instead of the whole instance root, and its run stage runs nginx as the base image's `nginx` user on port 8080. The pid file moves to `/tmp`, and nginx's cache directory belongs to that user. The `admin` service in `deploy/compose.prod.yml` and `deploy/three-host/compose.admin.yml` publishes `${ADMIN_HOST_PORT}:8080` and probes port 8080. The `Dockerfile` written by `endora new storefront` runs the server as `node`, and owns `.next/standalone` and `.next/static` by that user. `endora upgrade` does not rewrite these files: the 0.115.0 upgrade notes give the lines for an existing instance.
- 19d9ab3: `check:block-renderers` reports `raw-html` in a module package's admin layer and e-mail layer as well as its storefront layer: an editor component that draws a block on the CMS or e-mail canvas, and an e-mail layer, inject HTML only through `sanitizeRichHtml` or `sanitizeEmailHtml` in the same expression, so a canvas shows what the published page or the sent e-mail carries. The `mod-cms` page-builder guide's table of findings says so.
- 9d66a80: `endora check`'s estate lists `check:action-pins` as `repository-only`: it holds this repository's own GitHub workflows and composite actions to actions pinned to a commit with their release beside them, and a module package ships no workflow. `endora check` in a package runs nothing new.
- 1bc7405: `endora new` writes `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` and `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` into the backend environment of the compose file it renders, empty by default, so an instance can rotate its encryption keys.
- a042a94: Generated instances get the core application's runtime defaults:

  - `endora new instance` writes a root `.dockerignore` that leaves every `.env` (at any depth, examples kept), `deploy/.env`, `node_modules`, build output, `backend/var` and `.git` out of the image build context; `endora upgrade` writes it into an instance that has none and leaves an existing one alone.
  - `deploy/Dockerfile.backend` copies `apps/` and `backend/` instead of the whole tree, and runs the process as the base image's `node` user, owning the `backend/var` directory the compose example mounts a volume over.
  - `compose.dev.yml` publishes every development service on `127.0.0.1`; `DEV_SERVICES_BIND_ADDRESS` in `.env` moves it. `developmentPublishedPorts` reads the bound form.
  - `endora upgrade` reports an instance entry point that passes its own `trustedProxy` (or a Fastify `trustProxy`), which replaces what `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` say. The analysis is exported as `@endora-commerce/cli/rules/trusted-proxy-entries.js`.

- 120680d: The deployment notes `endora new` writes and `endora install` prints say that `CORS_ALLOWED_ORIGINS` also decides which pages may send the API a write that carries cookies, and that the admin session cookie is `SameSite=Strict`.
- Updated dependencies [e8de3cb]
- Updated dependencies [c1d7c84]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [9aa4a71]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [b259bef]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [1c7c958]
- Updated dependencies [b7775f6]
- Updated dependencies [427d4e2]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0

## 0.114.0

### Minor Changes

- 0caee01: `port-shape` gains signal 5, every extensible host has its aggregate port: each
  `CUSTOM_FIELD_HOST_BINDINGS` row's `aggregatePort` must be a published container name,
  registered by the row's `ownerModuleId`, on a port declaring `setCustomFieldValues`
  (`aggregate-port-unpublished`, `aggregate-port-not-registered-by-owner`,
  `aggregate-port-without-set-custom-field-values`). A caller of `checkPortShape` opts in with the
  new `aggregatePortHosts` input (and an optional two-way `aggregatePortLedger`); without it the signal
  is off and the result's new `aggregatePortFindings` is empty.

  The rule also exports `publishedPortDeclarations(file, text)`, the published ports one source text
  declares, so a second reader asks the `Container name:` question the same way. The estate entry of
  `check:release-intent` states that its contract-surface comparison is measured against this
  repository's own `v*` tags.

- 9ad3c39: The divergence report records an overlay module's `policyContributions` as `policy-participant`
  entries and a deployment's `policyParticipantGrants` as `policy-participant-grant` entries, both at
  rung 3 (`specs/188-policy-points/` FR-016). A grant carries its own reason; a `reasons` key for one
  is `stale-reason`. Two new findings: `unowned-policy-point` (a contribution or grant naming a point
  no manifest declares) and `policy-grant-not-a-package` (a grant naming a core or overlay module).
  `DivergenceInput` gains optional `policyPoints` and `coreModules`; `SEAM_CLASSIFICATION` classifies
  `policyParticipants` and `policyPoint`.
- 8fa4c6c: **Overlay modules can no longer decorate the guard seams** (`specs/189-command-middleware/` FR-052, issue #1841; D-296, narrowing D-156.4; deprecated in 0.113.0).

  **Breaking change.** An overlay's `ctx.di.decorate('commandBus' | 'auditLogService' | 'eventBus' | 'emFactory', …)` now fails composition with `GuardSeamDecorationError`, raised before anything is wrapped, so the container keeps the root's own registration. The error names the overlay module, the guard seam and its replacement. Move each wrap before upgrading:

  - A wrap that measures or logs writes → an `observe` command middleware.
  - A wrap that refuses writes (rate limit, freeze, maintenance) → an `admit` command middleware.
  - A wrap that adds a write to one action → a `beforeCommit` command hook, if the owner declares the action hookable.
  - A wrap of `eventBus` → `ctx.subscribe`, or an `afterCommit` hook.
  - A wrap of `emFactory` → no replacement; ask the owning module for a port.

  Decorating another overlay module's registration, a workspace module's in this repository, or any other root-supplied registration (`redis`, `orm`, …) is unchanged. The 0.113.0 divergence report lists every affected decoration as a `deprecated-decoration` warning.

  - `@endora-commerce/platform`: the `kernel.decoration.deprecated` warning is gone with the path it described. `DecorationRecord.deprecated` and the `flags` parameter of the decoration `record()` are removed, so code that reads the field no longer compiles (TS2339): drop the read, since only the refused path ever set it. The `kernel.decorations` line no longer carries `deprecated: true`.
  - `@endora-commerce/cli`: the `deprecated-decoration` finding of `endora generate` (and of `check:divergence`) has severity `error`, so `endora generate` now exits non-zero over a guard-seam decoration instead of printing it under `warnings:`.

- b480aa2: **`endora generate` refuses a sibling overlay's port that the consumer does not declare** (issue #1952;
  `specs/190-overlay-full-modules/contracts/overlay-ports.md` §5).

  **Breaking change.** Suppose an overlay module resolves a name that a sibling overlay module of the
  same deployment registers, and its manifest does not declare that sibling. It now gets a new
  divergence finding, `undeclared-port-dependency`. The finding has severity `error`, so
  `endora generate` and `check:divergence` exit non-zero, after writing their artefacts. It names the
  consumer, the provider and the name, at the resolution's file and line.

  The resolutions are read the way this repository's `check:port-dependencies` reads them, through
  the shared `resolutionsIn` of `@endora-commerce/cli/lib/port-registrations.js`:

  - `lazyPort(ctx, '<name>')` called by name, through an import alias (`import { lazyPort as lp }`),
    through a local binding of it, or through a namespace (`kernel.lazyPort(…)`);
  - every container cradle read: `ctx.cradle<C>().name`, a destructured cradle, and a factory's cradle
    parameter.

  The finding is raised whatever the consumer imports. That includes a consumer that uses a local copy
  of the interface instead of `import type` from the sibling's `ports.ts`, which the overlay boundary
  analysis never saw.

  Before upgrading, declare the provider in the consumer's manifest:

  ```ts
  export const manifest = defineModuleManifest({
    id: 'acme_reports',
    // New requirement: the overlay module that provides `loyaltyReadPort`.
    dependencies: ['acme_loyalty'],
    // …
  });
  ```

  Any of these also counts as declaring the provider, as in `check:port-dependencies`:

  - a dependency reached through another overlay module;
  - an `acknowledgedDependencies` entry on that name (`{ port }`);
  - a `nonBindingDependencies` entry on that name (`{ name }`), whichever module it names.

  Manifests are read as literals: a `dependencies` list or an entry that is not written as literals
  declares nothing. Names consumed from core modules or installed packages are unchanged.

  The divergence report now records a `port-consumed` entry for a core port resolved through an
  aliased, rebound or namespaced `lazyPort`, which it used to miss. Such an entry needs a reason in
  `divergence.ts`, as a bare `lazyPort` call always did.

  API changes:

  - `DivergenceFindingKind` and `DIVERGENCE_REMEDIES` (`@endora-commerce/cli/lib/divergence.js`) gain
    `'undeclared-port-dependency'`.
  - `@endora-commerce/cli/lib/overlay-boundary.js` exports `readManifestPortEdges` and
    `ManifestPortEdge`.
  - `@endora-commerce/cli/lib/port-registrations.js` exports `resolutionsIn`, `lazyPortCallees` and
    `isLazyPortCall`.
  - `resolvedNames` now also reads an aliased, rebound or nested-namespace `lazyPort` call.

- 1e5d7f1: `check:merge-participation` now prints an advisory, never a finding and never a non-zero exit, for
  an Organization or Project reference it cannot see: a persisted `<p>Type` or `<p>Kind` column beside
  a string-typed `<p>Id`, `<p>Key` or `<p>Ref` column of the same entity that no `merge.participates`
  reference of the module names. The pair is silenced by declaring it (with
  `polymorphic: { discriminator, value }` where it applies) or by a
  `// merge-participation: no-host-reference — <reason>` comment on either property. New exports from
  `@endora-commerce/cli/rules/merge-participation.js`: `polymorphicCandidatesFromSource`,
  `polymorphicReferenceAdvisories`, `describeAdvisory` and the `PolymorphicCandidate` and
  `PolymorphicAdvisory` types. `endora check` prints the advisories on the rule's lines as
  `advisory`; `RuleResult` gains an optional `advisories` field, which is never counted and never
  changes the exit code.
- b417685: **`endora generate` and the admin-forms analysis judge `fieldBehaviours`** (issue #2098, `specs/193-admin-form-extensions/` R-13, `contracts/field-rules.md` §4). Four new refusals:

  - `foreign-behaviour`: a core module's behaviour on another module's field set;
  - `behaviour-not-granted`: an installed package's behaviour on another module's field set, with no `formOverrideGrants` entry for that set in the deployment's `divergence.ts`;
  - `behaviour-not-accepted`: a behaviour whose target does not accept `behaviour`, unless it is the module's own slot field;
  - `unused-grant`: a grant that no override and no behaviour of its package uses. The boot refused this until now (owner ruling of 2026-12-01).

  Each deployment is judged against its own grants. Only a behaviour that passes counts towards clearing `required-not-fillable`. In `lib/admin-forms.js`, `FormsField` gains `accepts`, `FormsModule` gains `origin`, `formsModuleFromManifest` takes an optional `origin` (default `core`), `AdminFormsInput` and `AdminFormsPopulation` gain `formOverrideGrants`, and `formsModuleOriginOf` is new. `lib/deployment-grants.js` reads a deployment's grants. A caller that builds `FormsField` or `FormsModule` values by hand must add `accepts` and `origin`.

- 76a4f76: **`endora generate` warns `deprecated-slot-permission`** (issue #2099, `specs/193-admin-form-extensions/` D-300.91).

  - A slot contribution that still sets `writePermission` or `readPermission`, which the admin kit no longer reads, is reported once per slot as the warning `deprecated-slot-permission`, naming each property. It fails nothing. The remedy moves a write code to the module's `fieldSlotHook({ writePermissions })` and a read code to its backend `adminReads` `readPermission`.
  - `duplicate-slot-key` no longer compares `writePermission` between two contributions of one key on disjoint forms; it still compares `type`.
  - `FormsSlot` (`@endora-commerce/cli/lib/admin-forms.js`) replaces `writePermission?: string` with `deprecatedPermissions?: readonly ('writePermission' | 'readPermission')[]`; `DEPRECATED_SLOT_PERMISSIONS` and `DeprecatedSlotPermission` are new exports. A deprecated property is detected whatever its value reads as, so a non-literal `writePermission` no longer makes the slot unreadable. This is a change without a deprecation release on purpose: `FormsSlot` is not on the contract surface. `specs/conventions/contract-surface.md` § Kinds derives every entry "from the marker that already publishes each kind, never listed", and none of its kinds (ports, hookable actions and their data, manifest extension fields, host tables, policy points, command middleware, the form-extension declarations) reaches the CLI's `./lib/*.js` helper types, which are the `check:admin-forms` and `endora generate` scanners' internals.

### Patch Changes

- 7f311d8: `check:divergence` and `generate` read a `fieldSlotHook`'s `projects.unprojected` as literals and carry it, sorted by action, on each of the hook's `command-hook` entries; the report shows each writer with its reason (`specs/193-admin-form-extensions/` D-300.80). A `projects` or `unprojected` the analysis cannot read is a `computed-subject` that names it.
- c50daf2: Two overlay-scaffolding gaps left after `endora new module --entities` (#1852):

  - `endora generate` no longer drops overlay entities from the test entity index
    (`backend/test/entities.generated.ts`) without saying so. When no deployment is selected — several
    directories under `apps/` and no `DEPLOYMENT` in `.env`, or a `DEPLOYMENT` naming no directory —
    the index still names no overlay module, and the run now prints an `omitted` line. That line names
    each skipped deployment and its overlay modules that own a table, and says to set
    `DEPLOYMENT=<one of them>`. It is also in `GenerateResult.omitted`. The run is not refused, so
    an instance that uses no overlay keeps its one-command flow.
  - `endora new module --entities` in an instance stamps the module's first migration with the
    next stamp none of the deployment's overlay migrations already uses, the same way
    `endora new migration` stamps the next one. Ordering is per module, so this only keeps the
    stamps tidy. `migrationStampFor(now, taken?)` takes the taken stamps as a new optional second
    argument; without one it behaves as before.

- 23bd7f6: The overlay boundary analysis (`@endora-commerce/cli/lib/overlay-boundary.js`) reads an overlay
  manifest's `dependencies` array written `[…] as const`, with `satisfies`, or in parentheses — and a
  `manifest` object written in parentheses — the same as a bare literal. `readManifestDependencies`
  used to answer `null` for those spellings, so `endora generate` and `check:module-boundary` reported a
  correct `import type` from a declared sibling's `ports.ts` as `declared-dependency`. A list that is
  not a literal underneath — a name or a spread, with or without `as const` — still answers `null` and
  still fails closed.
- 67727e7: `SEAM_CLASSIFICATION` classifies the new `ctx.buyerSelfServiceCallGrant` and
  `ctx.buyerSelfServiceCallCheck` accessors as not seams: each returns a grant or a check the module's
  own manifest entitles it to, and any other is refused at composition (issue #2207).
- aa2ce81: `SEAM_CLASSIFICATION` classifies the new `ctx.buyerSelfServiceGrant` accessor as not a seam: it
  returns the grant of a buyer-self-service action the module's own manifest lists, and another
  module's is refused at composition (issue #2172).
- 596034e: `check:divergence` and `generate` now read `ctx.commandHooks(fieldSlotHook({ … }))`, the form
  `fieldSlotHook`'s documentation gives, instead of reporting it as `computed-subject` (#2081). The
  call yields the same `command-hook` entries as the literal entries the helper builds: one per
  `on` ref, phase `beforeCommit`, with the spec's `id` for one ref and `<id>-<action slug>` for
  several. The helper is read when it is imported from `@endora-commerce/platform`, its `id` is a
  literal and its `on` is a literal array, passed directly or spread into a literal array. Any
  other non-literal argument (a variable, or a spread of an array held elsewhere) is still refused.
  The `computed-subject` finding for it now names the unreadable call and lists the forms the
  analysis reads.
- 01c8a0b: `SEAM_CLASSIFICATION` classifies the new `ctx.erasureGrant` accessor as not a seam: it returns the
  grant of an erasure the module itself declares, and another module's is refused at composition
  (issue #2171).
- 0158c2f: `endora upgrade` (and `upgrade --finish`), reporting a wiring file it left alone because it was
  edited by hand, now links the steps of the 0.113.0 upgrade notes —
  https://docs.commerce.endora.software/upgrading-an-instance/0.113.0/#after-0-113-0-steps — instead
  of naming "the 0.113.0 upgrade note". Each release's upgrade notes are now a page of their own on
  the documentation site; _Upgrading an instance_ keeps the general guide, lists every release
  newest first, and keeps the old `#after-0-1xx-0` and section anchors as links to the new pages.
- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [32c1fb4]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ad40d0c]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [72fae14]
- Updated dependencies [9c0e686]
- Updated dependencies [5b23acb]
- Updated dependencies [b8c7ee2]
- Updated dependencies [7c8fec3]
- Updated dependencies [c6b2b9c]
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [74de9d9]
- Updated dependencies [f85c47b]
- Updated dependencies [de0e9c6]
- Updated dependencies [abbb71e]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [56c9c78]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0

## 0.113.0

### Minor Changes

- fa407b3: `endora new instance` / `endora install`: overlay code under `apps/` is now type-checked (issue
  #1847). Until now Node's type stripping was the only thing that read it, so an `enum` crashed the
  boot with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` and a type error after an upgrade appeared only at
  run time.

  A new instance gets:

  - `backend/tsconfig.apps.json` — extends `backend/tsconfig.json`, includes
    `apps/*/modules/**/*.ts` and `apps/*/*.ts` (admin layers and `*.test.ts` excluded), sets
    `erasableSyntaxOnly: true` and `noEmit: true`. Bare specifiers resolve through the instance's
    `node_modules` to the installed packages' `dist` declarations.
  - `typecheck` in `backend/package.json`:
    `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.apps.json --noEmit`, and a root `typecheck`
    that runs it (`pnpm -C backend run typecheck`).
  - `setup` runs `typecheck` after `generate` and `build` and before `migrate`:
    `pnpm run generate && pnpm run build && pnpm run typecheck && pnpm run migrate && pnpm run module:install --all`.

  An existing instance gets the file and the scripts from `endora upgrade` (the second run from
  0.112.0, see the #1848 entry of this release); a script you edited is reported, and then you add
  it by hand. The first run can report an `enum`, a `namespace` or a constructor
  parameter property your overlay code already has; replace an `enum` with a union of string
  literals and a parameter property with a declared field assigned in the constructor.

- 8f34079: **Breaking change** (issue #1848): an instance's overlay code is compiled, and a compiled tree that no
  longer matches `apps/` refuses to start.

  Overlay modules under `apps/<deployment>/modules/` used to be loaded as TypeScript with the types
  stripped, which strips decorators with them. They are now compiled like the rest of the backend:

  - `endora build overlays [--watch]` (new) refuses a broken layout, compiles `apps/` with the
    instance's own `tsc -p backend/tsconfig.apps.json` into `backend/dist/apps`, and copies each
    module's `i18n/` beside the code. The backend member's `build` is
    `tsc -p tsconfig.json && endora build overlays`, and `dev` runs `endora build overlays --watch`.
  - The compiled entry points (`index`, `worker`, `cli`, `module-commands/runtime`) compose from
    `backend/dist` and pass the instance root as `deploymentSourceRoot`. Before importing any overlay
    code, the platform compares every compiled unit with its source. An edit that was not rebuilt
    (`stale`), a module that was never built (`unbuilt`) or a compiled file whose source is gone
    (`orphan`) is refused with both paths and `Rebuild: pnpm run build`.
  - An overlay module is flat and is not a package. A `manifest.ts` below a module's root
    (`nested-module`) and a `package.json`, `tsconfig*.json` or bundler or test configuration inside
    a module (`package-in-disguise`) are refused by the build and by every process that resolves
    overlay modules.
  - `ComposeAppOptions`, `RunCliOptions` and `InstanceOperatorRuntimeOptions` take an optional
    `deploymentSourceRoot`. Without it, one line at boot says that freshness was not compared.
  - `@endora-commerce/cli` is declared in every new instance, because `build` runs it.

  **Upgrading an instance from 0.112.0 takes two runs of `pnpm run upgrade`.** The first run is made
  by the 0.112.0 CLI. It moves every release package to 0.113.0 and runs `setup`, and the instance
  keeps starting on its old wiring: overlay code is not compiled, and one line at boot says nothing
  was compared. The second run is made by the 0.113.0 CLI. It finds the instance at 0.113.0 and
  brings the wiring to the new rendering:

  - `backend/src/index.ts`, `backend/src/worker.ts`, `backend/src/cli.ts` and
    `backend/src/module-commands/runtime.ts` are rewritten;
  - `backend/tsconfig.apps.json` is written if it is absent;
  - the backend member's `build`, `dev` and `typecheck` scripts, the root `typecheck`, and the
    `typecheck` term of `setup` are moved.

  A file is rewritten only while it is exactly what 0.112.0 wrote. A file you edited is reported and
  left as it is. Re-apply your edit to the new rendering, which `endora new instance` shows, and run
  `pnpm run build`. From 0.113.0 on, one run of `pnpm run upgrade` does both halves: it hands the
  rest to the CLI it just installed (`endora upgrade --finish`).

- 223cec6: An overlay module may own database tables (issue #1850, `specs/190-overlay-full-modules/`
  FR-030 – FR-038). The platform reads the active deployment's overlay schema at runtime, as it reads
  an installed package's, and the refusals that stopped it are removed.

  - **Entities.** `backend.ts` exports `entities`, an array of classes. Each class needs exactly one
    tenancy classification and decorators from `@mikro-orm/decorators/legacy`. Every class under the
    module's `entities/` that carries entity metadata must be in that export.
  - **Migrations.** The module's `migrations/` directory is read one file at a time, with no barrel.
    Each file is named `<YYYYMMDDTHHmmss>_<module-segment>_<slug>` and exports exactly one class
    whose name the filename derives (`Migration<STAMP><PascalCaseTail>`), scoped by the module id.
    The migrations are ordered by the manifest's `dependencies` and owned by the module, so
    `module:uninstall --hard` reverts them. Each one runs inside the foreign-schema guard with the
    module's own entities as its owned set and no exemption. A write to another module's table is
    refused at `migrate` and the run rolls back.
  - **Refusals.** A schema that breaks these rules stops the API, the worker, `migrate` and every
    `module:*` command before anything opens. The refusal is `OverlaySchemaError`, and its `verdict`
    is `entities-not-array`, `entity-not-class`, `migration-file-shape` or
    `overlay-entity-unexported`. Each is printed as one sentence naming the file.
  - **API.** `configuredEntitiesFrom({ coreEntities, env, deploymentRoot })` and
    `discoverConfiguredMigrations(sources, env, deploymentRoot)` take the directory that holds
    `apps/`. Without it, or with `DEPLOYMENT` unset, the result is unchanged. `MigrationOrigin` gains
    `'overlay'`, and `ConfiguredMigrations` gains `overlays`. `composeApp`'s ORM reads the overlay
    schema from its `deploymentRoot`.
  - **Deprecated.** `refuseOverlaySchema` in `@endora-commerce/platform/composition` no longer
    refuses anything and is removed in 0.114.0. It is kept as a no-op so the 0.112.0 `migrate.ts`
    still loads on an upgrade's first run. `endora generate` no longer refuses a `migrations/` or
    `entities/` directory under an overlay module.
  - **Not yet scaffolded.** `endora new module --entities` and `--tenant-scope` still refuse for an
    overlay module, and say to write the entity and the migration by hand.

  **Upgrading an instance.** `backend/src/migrate.ts` imports `refuseOverlaySchema`, which now does
  nothing; delete the import and the call before 0.114.0, which removes it.
  `backend/src/mikro-orm.config.ts` does not yet pass the deployment root, so without it overlay
  migrations are not applied. `endora upgrade` rewrites both files while
  they are still exactly what 0.112.0 rendered. The new `mikro-orm.config.ts` passes
  `deploymentRoot` (`backend/dist`), and `migrate.ts` catches a refusal with `exitOnRefusal`. A file
  you edited is reported and left as it is. In that case, delete the `refuseOverlaySchema` import and
  call, and pass `deploymentRoot: fileURLToPath(new URL('.', import.meta.url))` to
  `configuredEntitiesFrom` and as the third argument of `discoverConfiguredMigrations`.

- 9ba6c77: An overlay module that owns tables now has a visible lifecycle and a place in the divergence
  report (issue #1851, `specs/190-overlay-full-modules/` FR-045 – FR-047).

  - **`module:status` lists a module's migrations.** `module:status <id>` prints the migrations the
    module owns under its row. Each one shows its class name, its origin (`core`, `external` for an
    installed package, `overlay`, `generated`) and whether the database has applied it or it is
    still pending. With `--json`, every row carries the same list as `migrations`. The listing comes
    from the order `migrate` runs and the ownership `module:uninstall --hard` reverts by, so it shows
    exactly what a hard uninstall would revert. A host passes that order through the new optional
    `OperatorRuntime.migrations`. `instanceOperatorRuntime` passes the instance's own order, so an
    instance's `module:status` lists its overlay modules' migrations with no change to its wiring.
    A runtime without it lists no migrations, as before.
  - **`column-extension` divergence kind.** `DivergenceKind` in `@endora-commerce/contracts` gains
    `'column-extension'`. `DivergenceDetail` gains its detail, which carries `dataRung: 'D2'` and
    the physical `x_*` columns. `endora generate` records one entry for each
    `defineColumnExtension(…)` call in an overlay module, keyed
    `column-extension:<module>:<host>`. The entry's subject is the host table and its owner is the
    module that owns the host. Like every other kind, it needs a sentence in the deployment's
    `divergence.ts` `reasons`. A host it cannot read as a literal is reported as `computed-subject`,
    and a table that is not an extensible host as `unowned-subject`. An exhaustive `switch` over
    `DivergenceKind` needs one more case.
  - **An overlay module's own tables are not a divergence.** The report's `notRecorded` boundary
    now names "an overlay module's own entities and migrations". After upgrading, run
    `endora generate` to re-render `divergence.generated.md` and `.json`. The re-rendered files
    carry the new boundary line and the new kind in `recorded`.

- 5a8bf7e: The CLI scaffolds an overlay module's schema (issue #1852, `specs/190-overlay-full-modules/`
  FR-055 – FR-058).

  - **`endora new module --entities [--tenant-scope org-scoped|customer-scoped|global]`** now works
    inside an instance. It writes `entities/<slug>-item.entity.ts`, with decorators from
    `@mikro-orm/decorators/legacy` and exactly one tenancy decorator (`org-scoped` by default). It
    adds `export const entities = [...]` to `backend.ts` and writes a first migration,
    `migrations/<STAMP>_<module>_init.ts`, with no barrel. The next steps now include `pnpm run
build` and `pnpm run migrate`. `--tenant-scope` without `--entities` is refused.
  - **`endora new migration <moduleId> --name <slug> [--dry-run]`** is new. It writes the next
    migration of an overlay module of the selected deployment (`.env`'s `DEPLOYMENT`, else the only
    directory under `apps/`). The file is `<YYYYMMDDTHHmmss>_<module>_<slug>.ts`, its UTC stamp is
    above `BASELINE_THROUGH`, and its class `Migration<STAMP><PascalCaseTail>` has empty `up()` and
    `down()`. An id that is not an overlay module of that deployment is refused, and so is the id
    of an installed package. The command exits 1 on a refusal and 2 outside an instance.
  - **`endora generate`** adds the selected deployment's overlay modules to the test entity index
    (`backend/test/entities.generated.ts`). Each module whose sources declare an `@Entity` class is
    keyed by its id and imports its `backend.ts`. An overlay id that an installed package already
    holds is refused.
  - **API.** `@endora-commerce/cli/lib/migration-naming.js` is new and exports `BASELINE_THROUGH`,
    `MIGRATION_FILE_RE`, `segmentFor`, `classNameFromFile`, `normalizeSlug`, `formatStamp`,
    `parseStamp`, `nextFreeStamp`, `migrationFileName` and `buildMigrationScaffold`. The root export
    adds `runNewMigration`, `emitOverlayModuleFiles`, `planOverlayModule`, `resolveOverlayHost`,
    `entitySource` and `initMigrationSource`. `collectEntityIndexEntries` takes an optional second
    argument with the overlay entries, and `collectOverlayEntityIndexEntries` is new.
  - **Fixed.** An entity scaffolded with `--tenant-scope global` no longer imports `Index`
    without using it. That unused import failed a type-check with `noUnusedLocals`.

- fae3dc5: Overlay modules can publish port types to each other, and the CLI holds the one import that may
  cross between them (issue #1854, `specs/190-overlay-full-modules/` FR-059, FR-070 – FR-072).

  - **`endora new module --ports`** now works inside an instance. It writes `ports.ts`, holding the
    port interface `<Pascal>ReadPort`, and a `ctx.di.providePort('<camel>ReadPort', …)` call in
    `backend.ts`. The next steps say how a sibling overlay module consumes it and name the
    `port-provided` reason the published port needs in `divergence.ts`.
  - **`endora generate` reports the overlay boundary.** An overlay module may import another
    overlay module only with `import type`, only from its `ports.ts`, only in the same deployment,
    and only when its manifest `dependencies` name that module (transitively). Every other import
    between two overlay modules is printed as `[overlay-boundary]` with each clause it fails. The
    run then exits 1, after writing its artefacts, as it does for a divergence finding.
    `GenerateResult` gains `overlayBoundary`.
  - **A port consumed from a sibling overlay module is not a divergence.** The report no longer
    records a `port-consumed` entry for it, and asks for no reason; the provider's `port-provided`
    entry stays. The report's `notRecorded` boundary names it. After upgrading, run
    `endora generate` to re-render `divergence.generated.md` and `.json`, and delete a
    `port-consumed:<module>:<port>` reason for such a port, which the report now flags as describing
    no divergence.
  - **API.** `@endora-commerce/cli/lib/overlay-boundary.js` is new. It exports
    `analyzeOverlayBoundary`, `analyzeOverlaySource`, `overlayEdgeOf`, `overlayBoundaryInputUnder`,
    `overlayDependenciesOf`, `readManifestDependencies`, `overlayModuleOf`,
    `describeOverlayBoundaryFinding` and `OVERLAY_BOUNDARY_CLAUSES`, with the types
    `OverlayBoundaryClause`, `OverlayBoundaryInput`, `OverlayBoundaryEdge`,
    `OverlayBoundaryFinding`, `OverlayBoundaryResult` and `OverlayModuleRef`.

- f73084f: **Breaking change** (issue #1855): an overlay module can ship an admin screen, and an instance's
  admin is built for one deployment.

  An overlay module under `apps/<deployment>/modules/<id>/` may now ship `admin/index.tsx`, exporting
  `contributions` like a package's `./admin` layer.

  - **`endora generate`** writes one registry per deployment under `apps/`, plus bare core's:
    `admin/src/deployments/<deployment>.generated.ts` and `admin/src/deployments/none.generated.ts`.
    They are not committed. The stylesheet enumeration gets one `@source` per overlay admin layer.
    The command also checks palette coverage per deployment. If an overlay admin page has no
    command-palette action of its own, or a landing route or sidebar entry no action targets, it
    writes everything and then exits 1, naming the manifest to fix. An admin layer saved as
    `admin/index.ts` rather than `admin/index.tsx` is refused before anything is written.
  - **The admin build selects one registry.** `admin/vite.config.ts` reads `DEPLOYMENT` from the
    environment, then from the root `.env`. Unset or blank builds bare core (`none`). A deployment
    with no registry stops the build with the file and `pnpm run generate`. React, React DOM, the
    admin kit and the admin shell resolve to the admin member's single copies, from overlay code too.
    `admin/src/main.tsx` renders the installed packages' screens, then that deployment's.
    `admin/tsconfig.json` type-checks `../apps/*/modules/*/admin/**/*`. `backend/tsconfig.apps.json`
    already left these files out.
  - **`endora new module --admin <section>` and `--action <id>=<route>`** now work inside an instance.
    `--admin` writes `admin/index.tsx` and `admin/pages/<Module>Page.tsx`. `--action` adds the
    manifest's palette action, gated by the module's first permission, with its keys in both
    bundles. `backend.ts` registers one gated admin route per action target.
  - **API.** `@endora-commerce/cli/lib/admin-artefacts.js` adds `emitDeploymentAdminRegistry`,
    `renderDeploymentAdminRegistriesInto`, `collectDeploymentAdminLayers`,
    `collectOverlayAdminSources`, `adminSourceRootIn`, `deploymentRegistryFileName` and
    `DeploymentAdminLayerError`. `emitTailwindRegistry` takes a fourth argument, the overlay
    `@source` paths. `@endora-commerce/cli/lib/admin-deployment.js` (`selectDeploymentAdminRegistry`,
    `adminSingletons`, `DEPLOYMENT_ADMIN_ALIAS`) and `@endora-commerce/cli/lib/palette-coverage.js`
    are new. `GenerateResult` gains `palette`, and `generatePaletteRefusal` is new.

  **Upgrading an instance from 0.112.0.** The second run of `pnpm run upgrade`, the one made by the
  0.113.0 CLI, also brings the admin member to the new rendering:

  - `admin/src/main.tsx`, `admin/vite.config.ts` and `admin/tsconfig.json` are rewritten. The new
    `vite.config.ts` imports `@endora-commerce/cli/lib/admin-deployment.js`, which the admin member
    already declares;
  - `admin/src/deployments/*.generated.ts` is added to `.gitignore`. Nothing else in that file
    changes.

  A file is rewritten only while it is exactly what 0.112.0 wrote. A file you edited is reported
  and left as it is. Re-apply your edit to the new rendering, which `endora new instance` shows,
  and run `pnpm run generate`. An instance with no admin member is not changed.

  **The admin image takes the deployment too.** `deploy/Dockerfile.admin` is an example the upgrade
  does not touch. A new instance's copy declares `ARG DEPLOYMENT=<deployment>` and
  `ENV DEPLOYMENT=$DEPLOYMENT` before `RUN pnpm run build:admin`. Add both lines to your copy, and
  pass `--build-arg DEPLOYMENT=<deployment>` where you build the image. Without them the image is
  bare core, and none of the deployment's overlay screens is in it.

- dae6119: MikroORM 7 (issue #1866). New rule `check:entity-decorators` (`@endora-commerce/cli/rules/entity-decorators.js`,
  and in `endora check` over a module package): a MikroORM decorator imported from anywhere but
  `@mikro-orm/decorators/legacy` — `@mikro-orm/core`, a driver package, `@mikro-orm/decorators/es`, or
  applied through a namespace import — is a finding. `endora new module` scaffolds entities with
  decorators from `@mikro-orm/decorators/legacy`, and `endora new instance` writes
  `@mikro-orm/decorators` beside the other `@mikro-orm/*` packages, from the platform's declared range,
  and no longer sets `emitDecoratorMetadata` in the backend's `tsconfig.json`.
- 8c4cf3b: MikroORM 7 (issue #1866). The platform declares `reflect-metadata` (`^0.2.2`) as a peer, and
  `endora new instance` writes it beside `@mikro-orm/decorators`. `@mikro-orm/decorators/legacy`
  imports it at load time while its own manifest calls that peer optional, so an instance that
  installed the platform's other peers and not this one could not import the platform's kernel.
- d47ec87: The divergence report records command middleware (`specs/189-command-middleware/`, issue #1840). An overlay module's `commandMiddleware` manifest declaration becomes a `command-middleware:<module>:<id>` entry on rung 2, with its phase and action filter, and needs a reason in `divergence.ts` like any other divergence; a declaration that is not written as literals is a `computed-subject` finding. Two new findings check `commandMiddlewareOrder`: `stale-middleware-order` (an entry naming no `admit` contributor of the deployment) and `incomplete-middleware-order` (an entry naming one module of a tie and not the other). `endora generate` now refuses an instance in which an installed package that is not one of the release's first-party module packages declares `admit` middleware, which the platform would refuse at boot.
- 130825d: The divergence report flags an overlay module's decoration of a guard seam (`specs/189-command-middleware/`, issue #1841; D-296, narrowing D-156.4). `DivergenceFinding` gains an optional `severity: 'error' | 'warning'`; absent means `'error'`, so every existing finding still fails. The new `deprecated-decoration` finding, of severity `'warning'`, is raised for each decoration of `commandBus`, `auditLogService`, `eventBus` or `emFactory` that a composition root supplies, names the overlay module's `backend.ts` and the replacement to use, and carries a `DIVERGENCE_REMEDIES` entry. A decoration of any other root-supplied name raises nothing new. `endora generate` prints warnings under `warnings:` and refuses a run only over an error finding. New exports from `lib/divergence`: `isDivergenceError`, `divergenceFindingCounts` and `divergenceExitCode`. **The finding becomes an error from 0.114.0**, when the platform refuses the decoration; the replacements are the platform changeset's table.
- 9c4ffea: `endora check` runs the new `check:merge-participation` rule over a module package
  (issue #1907): every persisted `organizationId` / `*OrganizationId(s)` / `projectId` / `*ProjectId`
  property of the package's own entities must be declared, with a disposition, by its manifest's
  `merge.participates`. New rule module `@endora-commerce/cli/rules/merge-participation.js`.

  `check:divergence` classifies the two record-merge members of `ModuleContext`, `ctx.merge.host` and
  `ctx.merge.participate`, as `own-surface`: a module making its own record type mergeable, or moving
  its own records after a merge, is not a divergence from core.

  The rule also reports `unguarded-reference-write`: a module file that sets a declared, not `kept`,
  reference in SQL (`insert into` / `update … set`) or a native ORM call, while its participation is not
  `freeze: 'guarded'` or the file never asks the freeze (`assertMergeWritable`, `mergeWriteRefusal`).
  New exports `entityTablesFromSource` and `referenceWriteFindings`.

- 6b4b37d: **Admin form extensions: the `admin-forms` analysis** (issue #2006, `specs/193-admin-form-extensions/` WP-D).

  - `endora generate` judges the admin forms of the installed packages and of each deployment under `apps/`: field slots, admin forms and input controls (`field-slots.md` §6). It refuses `unknown-field-set`, `unknown-form`, `unknown-anchor`, `foreign-slot-anchor`, `position-anchor-mismatch`, `duplicate-slot-key`, `slot-owner-not-a-dependency`, `required-not-fillable`, `undeclared-form`, `unrendered-form`, `control-without-declaration`, `declaration-without-control`, and any slot, control or rendered form it cannot read as literals. It warns on `ambiguous-slot-order` and `deprecated-anchor`. As with the divergence report, every artefact is written first and the run exits 1 after a refusal. Warnings refuse nothing. An installed package's own forms are not reported as unrendered: its host screens shipped in its release.
  - `required-not-fillable` (ruling D-300.12) refuses a `readOnly` override on a create form. It applies to a field required by core or by a tightened `required: true`, when no `fieldBehaviours` entry of the same module derives the field on that form.
  - `duplicate-slot-key` also fires when one key is declared on disjoint forms with a different `type` or `writePermission` (D-300.15). An `unknown-anchor` cycle names every slot in it, and a field-family member counts as shown where the form shows the family.
  - Placement is decided per form by `formLayout` itself (D-300.14), so a slot anchored on an own key declared once per form is placed on each form, and an own-anchor cycle is judged per form. A slot that only leads into a cycle is reported as leading into it.
  - In an instance, an overlay's render site that imports its form declaration as `./forms.js` from an unbuilt `forms.ts` now resolves under plain `node`, which strips the types. A `.tsx` declaration file, or a relative import inside the declaration file, is still reported unreadable.
  - The analysis is published as `@endora-commerce/cli/lib/admin-forms.js`. It re-exports `formLayout` and `applyFieldMoves` from `@endora-commerce/contracts`, where the layout lives (D-300.14).
  - The divergence report records `form-override` and `form-override-grant` entries, and names slot fields as the module's own surface (`notRecorded`). A `form-override` entry asks the deployment for a reason in `reasons`. A grant carries its own reason. An override is `computed-subject` when its target is not a literal. An instance report shows a field set's owner as a composition root's, and its boundary notes say so.
  - The CLI now reads `formOverrideGrants` from `apps/<deployment>/divergence.ts`. Before this release it dropped them silently (issue #2020).
  - `endora check`'s estate gains `check:admin-forms` (package scope, pending with the admin phase).

### Patch Changes

- 385d6ff: `module:divergence` classifies the new `ctx.entityExtensionLoaders` seam (`specs/187-side-table-extensions/` B1) as the module's own surface: a side-table loader reads the extending module's own declared table and is attached to a host read only when the caller names that module in `include`, so it changes nothing core answers. Without the entry every deployment reported an `unclassified-seam` finding.
- a7ef81c: `module:divergence` classifies the new `ctx.fieldSets` and `ctx.fieldFormats` seams (`specs/193-admin-form-extensions/` WP-B) as the module's own surface: the first lists the writers of a field set only its owner may register, the second validates a format in the module's own namespace. Without the entries every deployment reported an `unclassified-seam` finding.
- de08084: `endora check`'s estate lists `check-paid-admin-layers` (`specs/193-admin-form-extensions/` FR-126) as `repository-only`: it builds the paid PIM modules' admin layers against this repository's own built packages, which a module package has none of. `endora check` in a package runs nothing new.
- f382055: `endora generate`'s divergence report no longer under-reports overlay column extensions
  (issue #1941).

  - A `defineColumnExtension` imported under another name
    (`import { defineColumnExtension as extend }`) is recorded as a `column-extension` entry, as the
    unaliased call is.
  - A declaration whose columns are not literal keys of an object literal — a spread inside
    `columns`, a spread beside it, or a `columns` value held in a variable — is reported as
    `computed-subject` instead of being recorded with a partial or empty column list.
  - When the resolved `@endora-commerce/contracts` exports no usable `CUSTOM_FIELD_HOST_BINDINGS`,
    the derivation stops with an error naming the mismatch. Before, it read as an empty owner map and
    reported every column extension as `unowned-subject`.

- 2f14bfe: `endora new storefront`'s tracked-file mapping is now `storefrontRelativePaths`, with a regression
  test that proves the Windows case with `path.win32` (issue #1951). No behaviour change.
- d6d4b1f: Fix `endora new storefront` on Windows by normalizing tracked storefront paths before classifying files and packaging the reference.
- 66f08c6: `endora new instance` declares `@types/react` and `@types/react-dom` in the admin member's
  `devDependencies`, at the ranges the admin shell is built against (issue #1955). Without them the
  admin `typecheck` failed on the template's own `admin/src/main.tsx` with TS7016. An existing instance
  adds the two by hand: `pnpm --filter ./admin add -D @types/react@^19.2.14 @types/react-dom@^19.2.3`.
- 3073c13: The admin member's `tsconfig.json` that `endora new instance` writes looks in `@types` before a
  package's own files for a bare import (issue #1955). `react` and `react-dom` ship no types, so with
  `./node_modules/*` first their untyped `.js` matched and the React types declared beside them were
  never read: the admin `typecheck` failed with TS7016 on `react/jsx-runtime` and `react-dom/client`.
  `endora upgrade` rewrites the file while it is still as 0.112.0 rendered it; in an edited one, change
  `compilerOptions.paths['*']` to `["./node_modules/@types/*", "./node_modules/*"]`.
- a196cc5: The MikroORM CLI is not a supported entry point (issue #1865). The platform no longer installs
  `@mikro-orm/cli` or carries a `mikro-orm` configuration block, and `endora new instance` is now held
  by a test to never write either into an instance's manifests — it never did. An instance that added
  `@mikro-orm/cli` itself loses `mikro-orm debug`, `mikro-orm migration:*` and `mikro-orm schema:*`:
  remove it and use `pnpm run migrate`, `pnpm run setup` and `pnpm run module:status`. See
  _The MikroORM CLI is not supported_ in _Upgrading an instance_.
- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [9ba6c77]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [dca8dc0]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [3b6b9cc]
  - @endora-commerce/contracts@0.113.0

## 0.112.0

### Minor Changes

- e01e1ff: The estate manifest gains `check:text-budget` (issue #1451): a length budget on the English copy of five i18n key families — `*.page.description`, `*.subtitle` and `*.hint` at most 80 characters, `*.help` at most 280, `settingLabels.*.description` at most 120. `endora check` lists it as a `package`-scope rule whose package host is pending the relocation of the analysis into `./rules`.

### Patch Changes

- eeed5c8: `@endora-commerce/admin-kit` theme: the second card system and the legacy form, table and layout classes are removed from `theme.css` (issue #1502, UX audit SHELL-18). **Breaking for a theme or a module that renders or overrides these classes (0.x, so released as a minor).** Nothing in the platform renders them any more: issue #1492 moved their last renderers onto the kit.

  Upgrade note — replace each removed class with its kit primitive (`@endora-commerce/admin-kit/ui`) or Tailwind utility:

  - `.b2b-card`, `.b2b-card__head`, `.b2b-card__title`, `.b2b-card__sub`, `.b2b-card__body`, `.b2b-card__foot`: `Card`, `CardHeader`, `CardTitle` (an `h2`; `as` picks another level), `CardDescription`, `CardContent`, `CardFooter`. `CardContent` pads all four sides unless it follows a `CardHeader`, so do not add `pt-6`.
  - `.b2b-card__body--flush`: `<Card flush>` around a table.
  - `.b2b-card--clickable`: a `Card` with a `Link` inside it.
  - `.b2b-btn`, `.b2b-btn--primary`, `.b2b-btn--default`, `.b2b-btn--ghost`, `.b2b-btn--sm`, `.b2b-btn--lg`: `Button` (default variant), `variant="outline"`, `variant="ghost"`, `size="sm"`, `size="lg"`.
  - `.b2b-field` (input or textarea), `.b2b-select`, `.b2b-label`, `.b2b-help`: `Input`, `Textarea`, `Select`, and `FormField` for the label and the hint.
  - `.b2b-field--addon` and `.b2b-input-wrap` (a search box with a leading icon): `ListToolbarSearch` from `@endora-commerce/admin-kit`.
  - `.b2b-tbl`: `Table`, `TableHeader`, `TableRow`, `TableHead`, `TableCell`.
  - `.b2b-row`, `.b2b-col`, `.b2b-mono`: `flex items-center gap-3`, `flex flex-col gap-2`, `font-mono`.

  A theme that overrode one of these classes in its stylesheet now overrides nothing; move the override to the kit primitive's tokens (`--card-pad`, `--fs-section-title`, `--r-*`, `--primary-*`) or to a still-published class such as `.b2b-badge`. The badge, tabs, page frame and drawer/scrim classes stay.

  `@endora-commerce/cli`: `endora new module --admin` scaffolds its screen's card as `<CardContent>` without the `pt-6` workaround, which drew 24 px of top padding above 16 px sides.

- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [074f500]
- Updated dependencies [cec9beb]
- Updated dependencies [90320fd]
- Updated dependencies [42febee]
- Updated dependencies [98c0411]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [f6dda10]
- Updated dependencies [ee6062c]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [6155f4b]
- Updated dependencies [5850aac]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [8a06dc5]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [2e287a5]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
  - @endora-commerce/contracts@0.112.0

## 0.111.0

### Minor Changes

- 1937bed: `endora new instance` wires `module:schema-extensions` as the sixth operator command (issue #1036): `backend/src/module-commands/schema-extensions.ts`, a `module:schema-extensions` script in the backend member and in the root, and a README line. In the instance root, `pnpm run module:schema-extensions list` shows the declared extension columns and orphaned ones, `pnpm run module:schema-extensions drop <moduleId> [--key <key>] [--confirm]` removes orphaned ones as an audited Command, and `pnpm run module:schema-extensions audit-packages` lists what the foreign-schema guard would refuse without executing anything. An existing instance adds the four-line file and the two scripts by hand (_Upgrading an instance_, "The schema-extension commands run in the instance").
- cffa0bf: A manifest action can declare the admin API route its screen opens on (issue #1088). `ModuleActionSchema` (`@endora-commerce/contracts`) gains an optional `entryApiRoute`, a path under `/api/v1/admin/` written as the route registers it; nothing reads it at runtime and existing manifests are unchanged. `check:action-route-permissions` (`@endora-commerce/cli/rules/action-route-permissions.js`) compares `requiredPermission` against that route alone, at a new `declared` resolution level, instead of reconstructing an entry route from `targetRoute`; a declared route that no registration answers is reported `unresolvable` rather than replaced by the reconstruction. Declare it only where the reconstruction picks the wrong route: a screen served by an API its admin path does not name. `_lifecycle`'s `open-command-outbox` declares `GET /api/v1/admin/command-outbox`, and `import_export`'s two actions declare `GET /api/v1/admin/import-export/entities`, so their three ledger entries in the repository host are gone. The admin-actions module documentation (English and Polish) describes the field.
- f39d37f: New rule `custom-field-writes` (`specs/175-buyer-input-custom-fields/`), exported from `./rules/custom-field-writes.js`: a custom-field host's literal `customFieldWrites` manifest export is read as source and held to the routes the module registers and to the built contracts' body schemas. Nine findings — `entity-type-undeclared`, `create-without-values`, `update-without-values`, `declared-route-missing`, `undeclared-write-route`, `exemption-without-reason`, `surface-without-contract`, `surface-without-test` and `computed-declaration`. `endora check` lists it as a `package`-scope rule whose package host is pending. The route reader of `./rules/action-route-permissions.js` gains an optional `pathPrefix` (default `/api/v1/admin`) and records each registration's `schema.body` identifier as `body`.
- 3f95d1c: **`command-hook` divergence kind** (`specs/176-command-hooks-outbox/` FR-026). `endora generate` records each `ctx.commandHooks` entry of a deployment's overlay modules as `command-hook:<module>:<action>#<id>`, on rung 2 beside interceptors, and asks a reason for each in the deployment's `divergence.ts`. The action is read from a published ref (`ORGANIZATION_HOOKABLE_ACTIONS.register`), a `hookableAction('…')` call or a literal `{ action: '…' }`; any other spelling is a `computed-subject` finding. An instance's report states that it does not attribute a hooked action to its owner. The rung-2 cost sentence now names hookable actions too.
- 8a4ca9c: New rule `check:extensible-tables` (`specs/178-extensible-columns/` FR-072), at `@endora-commerce/cli/rules/extensible-tables.js` and hosted by `endora check` for a module package that owns an extensible table: in an `up()` of such a module's migration, `drop table`, `alter table … rename to`, `create table … as select … from`, `insert into … select * from` or `select * into … from` on an extensible table (`extensible-table-rebuild`), and — in the repository host — a custom-field binding whose owner is not the table's (`binding-owner-mismatch`). `sqlTableAccesses` now records a table a statement reads before it writes as a write, and reads the writes inside `do $$ … $$` blocks and `create function|procedure` bodies, which `check:module-boundary`'s R2 did not see before; one previously hidden R2 write in this repository is now ledgered.
- 498b99b: `endora new instance` scaffolds the backend under a supervising parent (issue #596), so a backend that is alive but no longer answering is restarted, as the storefront has been since #152. The instance gains `backend/scripts/supervise.mjs`, carried byte for byte from the platform repository's copy (the CLI's build writes it into `dist/backend-supervisor.mjs`, and `prepack` refuses a tarball without it). `deploy/Dockerfile.backend` now ends in `CMD ["node", "scripts/supervise.mjs", "dist/index.js"]`, and the `backend` service of every compose example sets `init: true` and `stop_grace_period: 30s`, which leaves the supervisor's 25 s kill grace room for the queue consumers to drain. The supervisor probes `/api/v1/_health` and counts any HTTP status as an answer; it is tuned with the optional `BACKEND_SUPERVISOR_*` variables. `backend-migrate`, `backend-install` and a `node dist/worker.js` worker tier keep their own commands, unsupervised. The scaffolded storefront's `scripts/supervise.mjs` is the same file with the storefront's profile; its behaviour is unchanged. An existing instance copies the file and edits its Dockerfile and compose service by hand (_Upgrading an instance_, "A backend that stops answering is restarted").

### Patch Changes

- 4c4c869: `requireModuleLayout` (`@endora-commerce/cli/lib/module-roots.js`) now refuses with exit 2 when a module package's emitted manifest is older than its `src/manifest.ts` (issue #104). The layout is read out of the generated manifest index, which imports every package's built manifest, so a check resolving it without a rebuild answered about the previous build; six checks called `refuseStaleEmittedArtefacts` themselves and the rest did not. Every check that resolves the module layout now inherits the refusal, which names the stale package and asks for `pnpm run build:packages`. A caller that resolves the layout with `resolveModuleLayout` directly is unchanged.
- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- cbbf070: `check:platform-surface` now reads a module's test files (`*.test.ts`, `*.test.tsx`) and judges them on which subpaths of `@endora-commerce/platform` they name: a host-internal subpath such as `./composition` is `host-internal-subpath`, an undeclared one `unpublished-subpath` (issue #114). Test files are not asked the symbol question and do not count toward the host-dependent coverage floor. `endora check` over a module package applies the same rule to the package's tests. New exports from `@endora-commerce/cli/rules/platform-surface.js`: `isPlatformSurfaceTestSource` and `collectPlatformSurfaceTestSources`.
- e135ccc: `endora new module --worker` emits a queue whose `removeOnComplete` / `removeOnFail` default job options carry an `age` bound beside the `count` bound (issue #1248): one day for a completed job, seven days for a failed one. The emitted comment says why the age alone does not empty a quiet queue, and that a queue whose jobs carry personal data also needs a scheduled `queue.clean`.
- 4d7b141: The instance scaffold's `backend/src/migrate.ts` migrates through `migrateUpVerified(orm)` instead of a bare `orm.getMigrator().up()`, so an instance's `pnpm run setup` gets the verified run of declared extension columns (one transaction, the verifier before commit, generated-step history pruning, orphan marking of vanished packages). An existing instance should apply the same one-line change to its own `backend/src/migrate.ts`.
- 027aba4: The command-coverage rule (`@endora-commerce/cli/rules/command-coverage.js`, run by
  `endora check` and by `check:command-coverage`) counts `upsert` and `upsertMany` as writes
  (issue #352). Like `create` and `remove`, they count only when called on an EntityManager
  (`em`, `tx`, `this.em()`, …), because `upsert` is also an ordinary service method name.
  A method whose only write is `em.upsert(…)` or `em.upsertMany(…)` outside `CommandBus.run`
  is now reported as an unaudited write, and a `command-coverage-ignore:` comment on it is no
  longer reported as stale. A module package that upserts outside a Command now has to run the
  write through a Command, record an audit entry, or add a `command-coverage-ignore: <reason>`
  comment.

  `mod-assets-library`: the two upserts this found, the cleanup-ledger `record` and the
  hard-delete job's permalink release, carry a `command-coverage-ignore` comment (storage and
  retention bookkeeping with no operator behind it and nothing to undo). No behaviour change.

- 1daba64: `endora --help` now lists every sidebar section `new module --admin` accepts, read from
  `AdminNavSectionNameSchema` in `@endora-commerce/contracts` — the set the flag is validated
  against — instead of a hand-written list that had gone stale and omitted `crm` and `work`.
- d290897: `check:port-catches` (`@endora-commerce/cli/rules/port-catches.js`) attributes a call through a door's method per receiver rather than by the method's name (issue #459). A key whose every value is a closure that only uses a port on the way to data, such as `{ find: (id) => port.findById(id) }`, is no longer reached by any call that merely spells it. Previously `em.find(…)` inside an unrelated `commandBus.run` callback read as the door's `find`, and a `catch` around the Command was reported as swallowing the door owner's gate. Such a call now reaches the key through the holder its receiver resolves to, or through the holder an argument resolves to under the key the call names, so `commandBus.run(command)` is judged against the `run` of the Command actually passed, wherever it was built. A key that holds the port itself, an alias or an accessor still answers by name, and so does a property read. On this repository the population drops from 304 to 278 sites, none of them a violation, and one ledgered `catalog` artefact (`product-page-revalidation.ts:keysOf`) is retired.
- 01e73d1: `endora dev` no longer waits out the whole 10 s grace when a layer fails. A group signal
  reaches only the processes in the group when it is sent, so a process a layer started just
  after the polite stop (for example the script `pnpm run` had not spawned yet) kept running until
  the forced stop. `superviseDev` now repeats SIGTERM to the layers still running every 250 ms
  during the grace; SIGKILL still comes only once the grace is up.
- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [20cda0c]
- Updated dependencies [48b2505]
- Updated dependencies [c24bd3c]
- Updated dependencies [6b664cd]
- Updated dependencies [cd05402]
- Updated dependencies [91272e6]
- Updated dependencies [eb4dbc6]
- Updated dependencies [e2669cd]
- Updated dependencies [aec841a]
- Updated dependencies [da2b459]
- Updated dependencies [77904b3]
- Updated dependencies [4ab926c]
- Updated dependencies [a3b1da5]
- Updated dependencies [28fc1c7]
- Updated dependencies [2b12d58]
- Updated dependencies [9110863]
- Updated dependencies [2905024]
- Updated dependencies [ae1cedf]
- Updated dependencies [6f0debc]
- Updated dependencies [d6e7a55]
- Updated dependencies [62d3e2d]
- Updated dependencies [0b2f558]
- Updated dependencies [dc9bbea]
- Updated dependencies [7a3673f]
- Updated dependencies [1c3366d]
- Updated dependencies [ea965bb]
- Updated dependencies [fc08f90]
- Updated dependencies [d34fe02]
- Updated dependencies [59b5246]
- Updated dependencies [c55dcf5]
- Updated dependencies [3e7b0b6]
- Updated dependencies [d68aa70]
- Updated dependencies [0b991d6]
- Updated dependencies [9af7a64]
- Updated dependencies [ecbebe2]
- Updated dependencies [e61a12b]
- Updated dependencies [d362c3c]
- Updated dependencies [ef9630f]
- Updated dependencies [b7a9c8e]
- Updated dependencies [75f89d2]
- Updated dependencies [ca66684]
- Updated dependencies [b6fd6df]
- Updated dependencies [6658f0f]
- Updated dependencies [877477b]
- Updated dependencies [767d5de]
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/contracts@0.111.0

## 0.110.0

### Minor Changes

- 0b64c13: **Breaking for scripts that call `endora new module`.** A title-case `--name` is now refused
  before any file is written, and the command exits non-zero. The name becomes the module's
  manifest `name` and its English `module.name`, and both are held to sentence case: capitalise
  the first word only. Change the `--name` in your script; nothing else changes.

  Refused:

  ```bash
  endora new module demo_widgets --name "Demo Widgets" --description "Widgets for the demo."
  # --name "Demo Widgets" is not sentence case (Widgets). Write "Demo widgets": …
  ```

  Accepted:

  ```bash
  endora new module demo_widgets --name "Demo widgets" --description "Widgets for the demo."
  ```

  Acronyms such as `ERP` and the allowlisted product names (for example `Google Analytics`) are
  accepted as typed. A product name that must keep its capitals belongs in the allowlist.

  The rule and its allowlist are exported as `@endora-commerce/cli/lib/sentence-case.js`
  (`judgeSentenceCase`, `toSentenceCase`, `SENTENCE_CASE_PROPER_NOUNS`).

- 3fed394: A check that runs several of the CLI's source recognisers over one tree can now parse each file once (issue #910). The new `@endora-commerce/cli/lib/parsed-source.js` exports `withSharedParses(work)`: inside `work`, `namedSpecifiers`, `sqlTableAccesses`, `declaredIndexes` and `declaredTableNames` share what they read from a `(file, source)` pair instead of each calling `ts.createSourceFile` again. The scope keeps the small answers for its whole length and only the most recent parse tree, so memory stays flat; outside a scope nothing is kept and every call behaves exactly as before. `work` must be synchronous: a `work` that returns a promise throws a `TypeError`. `parseSource(file, source)` and `rememberRead(read, file, source, derive)` are exported so a rule's own reads can share the same scope. In `rules/subscribe-seam.js`, `findBareSubscriptions`, `findWorkerFactories` and `findSeamForwarders` share one parse per file inside a scope, and `findWorkerSites` now parses only files that import BullMQ's `Worker` or call a worker factory. No result changes.

### Patch Changes

- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- 717e4c6: The comment above the storefront's proxy buffers in the generated `deploy/nginx.example.conf` no longer describes a quick-order preview cookie: since issue #809 the preview is kept by the backend, and nothing the storefront writes depends on nginx's default header buffers. The buffer lines themselves are unchanged.
- 7a0f3e2: `endora` loads a command's code only when that command runs. `endora dev` (an instance's `pnpm run dev:all`) and `endora --help` no longer load the TypeScript compiler, which only `endora check` uses. Each of them used to spend about two seconds of CPU on it before doing anything. `endora dev` now starts its first layer in under a tenth of a second.
- 4940f0a: The nginx examples a new instance is scaffolded with (`deploy/nginx.example.conf` and `deploy/nginx.paths.example.conf`) now give the storefront's `location` the same proxy buffer headroom as the repository's own example: `proxy_buffer_size 16k; proxy_buffers 8 16k; proxy_busy_buffers_size 32k;`, with the same comment. nginx's default buffers stay the contract; this is extra room for headers an operator adds. An existing instance can copy the three lines into its storefront `location` by hand.
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [ff60e93]
- Updated dependencies [6f19230]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [248bf1b]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [a6bc891]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [29d7e90]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0

## 0.109.0

### Minor Changes

- 8082616: A storefront that is alive but no longer answering is now restarted (issue #152). `endora new storefront` writes a `Dockerfile` whose command is a supervising parent, `scripts/supervise.mjs` (part of the scaffolded tree): `CMD ["node", "storefront/scripts/supervise.mjs", "storefront/server.js"]` replaces `CMD ["node", "storefront/server.js"]`. The supervisor runs the standalone server as its child, forwards `SIGTERM`/`SIGINT`/`SIGHUP` and the child's exit code, probes `http://127.0.0.1:$PORT/robots.txt`, and after three consecutive unanswered probes sends `SIGTERM`, then `SIGKILL`, and exits `1` so the restart policy starts a fresh container. Any HTTP status counts as an answer. It is tuned or switched off with the optional `STOREFRONT_SUPERVISOR_PROBE`, `_PROBE_URL`, `_INTERVAL_SECONDS`, `_TIMEOUT_SECONDS`, `_FAILURES`, `_START_GRACE_SECONDS` and `_KILL_GRACE_SECONDS` variables; an unreadable value stops the container at start. The `storefront` service in the instance's compose examples (`deploy/compose.prod.yml` and `deploy/three-host/compose.storefront.yml`) now sets `init: true`. An existing storefront picks this up by copying `scripts/supervise.mjs` and the Dockerfile's last stage; nothing else changes.
- 0d6983a: `@endora-commerce/cli/lib/sql-tables.js` can read DDL that targets an existing table (issue #108). `sqlTableAccesses(source, file, options?)` takes a new optional third argument, `SqlTableAccessOptions`: with `{ ddl: true }` it also reports the table named by `create [unique] index … on`, `alter table`, `drop table`, `comment on table` / `comment on column`, `create trigger … on` and `drop trigger … on`. Quoted and unquoted names, schema-qualified names, `if [not] exists`, `only` and `concurrently` are all read. Each of these is a `write` access with the new `syntax: 'ddl'`. A table that the same source creates with `create table` is not reported. `drop index` names an index, not a table, so it resolves through `indexTables` (index name to table); build that map with the new `declaredIndexes(source, file)`. Calls without the option behave exactly as before. `SqlAccessSyntax` now includes `'ddl'`, so a `switch` over it that checks it covers every case needs one more branch.

### Patch Changes

- 5d192d3: A storefront added after an `endora install --no-storefront` run is no longer a silent mismatch of `REVALIDATE_SECRET` (#112).

  - `endora install --no-storefront`: the closing text says whether `REVALIDATE_SECRET` in the instance's `.env` holds a value (a plain run generates none, so it is empty), what to set before a storefront is added, and prints the command that adds it — `pnpm exec endora install <dir>-storefront --only storefront --api-url … --storefront-url … --revalidate-secret <the same value>`. The refusal for a storefront that cannot be written from here, and the wizard's parts question, point at the same command instead of `endora new storefront <dir>`.
  - `StorefrontRevalidator`: a warning identical to one logged in the last minute — same storefront, same status, or a transport failure again — is held and counted, and the next one logged carries `suppressed`, the number held. A 2xx answer clears the record for that storefront. A revalidator constructed without `logger` now reports through the platform logger instead of discarding the warning, so a refusal during a module activation or from the settings cache screen is logged too. The secret is never logged.

- bbf7182: `endora new module` no longer tells you to declare the new package in `backend/package.json` by hand: the platform's manifest generator now writes that dependency itself, beside the module's own `package.json`, `LICENSE` and `README.md`. The next steps also say that the package must be built before the generator or its check runs again.
- f261ed3: The sales channel's `isPublic` flag is retired in favour of the pricing display-mode chain
  (issue #492; closes #467). The flag was documented as anonymous-price visibility, but every read of
  it withheld prices from **everyone** on the channel, signed-in buyers included, beside a chain that
  already says "prices after sign-in" per channel: `pricing.unauthenticated_display_mode = none`.

  **Behaviour change.** Signed-in buyers on a channel that had `isPublic = false` now see prices
  according to the display-mode chain (their organization's override, else the channel's
  `pricing.default_display_mode`), where they used to see none — on the catalogue listing, the product
  page, product links, search, comparisons, and the price sort and range, which are no longer refused
  to them. Anonymous visitors on such a channel still see no prices: the migration below carries that
  half of the flag over. A channel that had `isPublic = false` **and** its own value for
  `pricing.unauthenticated_display_mode` keeps that value, so its anonymous visitors now see prices if
  that value is a priced mode. A new channel, the boot-time default channel included, no longer starts
  with prices hidden from everyone; it follows the chain like any other.

  The display-mode chain itself is unchanged (owner ruling of 2026-10-28): a product or category
  override takes precedence over the channel's `pricing.unauthenticated_display_mode`, also for
  anonymous visitors, so a product overridden to `gross_only` shows its price to guests on a channel
  whose guest mode is `none`. An organization override still applies to signed-in buyers only.

  - **`@endora-commerce/platform`.** New migration `Migration20261028T173317CoreSalesChannelsRetireIsPublic`
    (core): every channel with `is_public = false` and no value of its own for
    `pricing.unauthenticated_display_mode` gets `"none"` as its per-channel value, then
    `sales_channels.is_public` is dropped. It refuses — rather than migrating into showing prices — a
    database that has a non-public channel but no registered `pricing.unauthenticated_display_mode`
    setting; start the platform once on the previous release, so the settings reconciler registers
    it, and migrate again. Because the column is dropped, stop processes running the previous release
    before migrating. `SalesChannel.isPublic` and `CachedChannel.isPublic` are removed;
    `SALES_CHANNELS_CACHE_KEY_PREFIX` moves from `sales-channels:v3:` to `sales-channels:v4:`, so no
    process reads an entry cached in the other shape. The default-channel reconciler no longer sets
    the flag.
  - **`@endora-commerce/contracts`.** `ResolvedSearchChannel.isPublic` is removed — drop it from the
    context you hand `SearchQueryPort`. No public HTTP shape carried the flag, so no response changes
    shape. The `SALES_CHANNEL_AUDIT_ACTIONS` documentation now says who writes each row: the identity
    Commands (with `stateBefore` / `stateAfter` snapshots) since #484.
  - **`@endora-commerce/mod-catalog`.** `CatalogResolvedChannel.isPublic` and the `isPublic` field of
    `ProductLinkService`'s storefront context are removed. The catalogue no longer skips pricing on
    a channel: prices follow the viewer's display mode (a viewer whose mode is `none` gets the
    withheld answer, `resolvedPrice.displayMode: 'none'`, where the channel used to answer
    `resolvedPrice: null`). The price controls are refused only where the page's display mode is
    `none`; the reason "This sales channel does not publish prices…" is gone.
  - **`@endora-commerce/mod-search`.** The service's `ResolvedSearchChannel.isPublic` is removed, and
    hits are always resolved for the viewer.
  - **`@endora-commerce/mod-comparisons`.** A comparison is priced for the viewer on every channel.
  - **`@endora-commerce/mod-sales-channels`.** The channel form's _Open to anonymous visitors_ hint
    gains a second line pointing to the guest display mode, with a link to _Pricing settings_
    (`identity.anonymousAccess.pricesHint`, `identity.anonymousAccess.pricesLink`, English and
    Polish). New channels are no longer written with the flag.
  - **`@endora-commerce/mod-price-lists`, `@endora-commerce/mod-i18n`.** _Pricing settings_ states,
    under the two default modes, that a channel's own value wins over them and that a product or
    category override takes precedence over both, for anonymous visitors too
    (`priceLists.displayModes.settings.precedenceHint`).
  - **`@endora-commerce/demo-composition`.** The `pl_b2b_vip` channel is created without the flag and
    a new step, _the VIP channel hides prices until sign-in_, sets its
    `pricing.unauthenticated_display_mode` to `none`; its signed-in buyers see prices. `pl_retail`
    publishes prices to everyone, as before.
  - **`@endora-commerce/mod-settings`, `@endora-commerce/cli`.** Comments only: the cache-clear
    namespace names the new key prefix, and the channel-resolution rule no longer cites the flag.

- eeed924: `endora new module` scaffolds a package whose co-located tests are type-checked: the test patterns are excluded in `tsconfig.build.json` (the emit) rather than in `tsconfig.json` (the type-check), and a package with an admin layer gets a `tsconfig.ui.build.json` that extends `tsconfig.ui.json` and adds only the test exclusion. A package scaffolded earlier keeps working; to have its `src/**/*.test.ts` files type-checked, make the same move by hand and point the `build` script's UI compile at `tsconfig.ui.build.json`.

  `contextAdmits` is also exported from `@endora-commerce/page-builder-core/context-admits`, a module that imports nothing but a type, so a Node program can use the rule without compiling the editor. The export from the package root is unchanged.

- 9cb3c8d: `check:platform-surface` gains a signal for issue #84: a name the platform's published barrels export and a workspace package the platform depends on (`@endora-commerce/contracts`) also exports must resolve to that package's own declaration, or it is a finding. `@endora-commerce/cli/rules/platform-surface.js` exports `scanSharedNames`, `checkSharedNames`, `sharedNameRefusal`, `sharedNameRemedyOf` and `dependencyDeclarations`, with the `SharedNameInput`, `SharedNameFinding`, `SharedNameFindingKind`, `SharedNameScan`, `SharedNameResult` and `LedgeredSharedName` types.

  `@endora-commerce/platform`: the lifecycle orchestrator's optional `log` dependency is typed as the contracts' `ModuleLifecycleLogger` instead of an inline copy of the same shape. Structurally identical, so no caller changes.

- b6c9cb9: The `port-catches` rule (`@endora-commerce/cli/rules/port-catches.js`) follows a holder built from
  a deps bag and attributes its gates per method (issue #576).

  `new C({ k: lazyPort(ctx, 'somePort') })` still carries nothing as a value. It is now tracked as a
  holder: a class instance, a closure or an object literal, bound to the declaration that holds it
  (destructurings included) and passed on through parameters, `this.<field>` and container
  registrations. A call on a holder reaches what **escapes** the method or closure it resolves to:

  - `read.list()` reaches what `C#list` reaches, and `read.getOrFail()`, a row read, makes no site;
  - `this.deps.audience(id)` reaches what the closure under `audience` in _this class's own_ bag
    reaches. Keys are looked up in the literal the receiver holds, not by their spelling across the
    module;
  - a presence answer the callee's own `catch` consumes (e.g. `if (!(err instanceof
ModuleDisabledError)) throw err; return record(err)`) does not reach the caller's `catch`.

  The D-88 `this` hop pulls a holder call's escaping gates into the calling method. A call the value
  tables already judge keeps exactly its gates. A pin over a name the holder tables follow now reads
  stale ("the analysis already follows the name without it"). `PORT_CATCH_UNIT=<regex>` prints what
  escapes each matching unit. A tree's site population grows: holder method reaches the analysis
  could not see before join it.

- cce12dd: The `port-catches` rule (`@endora-commerce/cli/rules/port-catches.js`) no longer treats an
  object-literal property name as a binding (issue #100).

  `{ value: lazyPort(ctx, 'somePort') }` used to make every bare identifier `value` in the module
  read as that port, so an unrelated `const value = makeEngine()` around a `try`/`catch` became a
  reported site. Deps-object keys are now a table of their own, reached only through an expression
  that reads a property, and the analysis follows the value through the shapes that do:

  - a property read, `x.key` / `x.key.method()`;
  - a call through a key whose value is an accessor closure —
    `{ sender: () => cradle().transactionalEmailSenderAccessor() }` read back as
    `const s = deps.sender(); s.send(…)`, whatever the local is called;
  - a destructuring, `const { key } = x`, `const { key: local } = x`, `({ key }: Deps) => …`;
  - a class's own method returning a carrying value, `const p = this.#port()`.

  The mirror holds too: a property read no longer answers to a local `const` of the same spelling.

  `PortCatchInput` gains an optional `pins` (`Record<'<file>:<name>', PortCatchPin>`): a host can
  declare an alias the analysis provably cannot derive, so the `catch` around it stays judged.
  `CheckResult.stalePins` lists every pin that no longer describes the tree — its file is gone, it
  names a gate no module provides, no site reaches a port through the name, or the analysis already
  follows the name without it — and a host should fail on any of them.
  `findPortCatches` and `checkPortCatches` keep their signatures. A tree's site population moves:
  sites that existed only through a shared spelling leave it, and port reaches the old spelling match
  missed (an accessor's result bound under another name, a renamed destructuring) join it.

- f8effbf: Two static-check rules under `@endora-commerce/cli/rules/*` read their subject more precisely.

  - **`subscribe-seam`** (issue #90). A worker returned from an arrow function through a conditional,
    parentheses, an `as` assertion or a non-null assertion — `() => cond ? createXWorker() : null` —
    now counts as handed to the caller, both when the arrow is a worker factory and when it returns a
    factory's call. Before, only an arrow whose body was the call itself counted, so such a factory
    was reported as dropping its worker. A call that is only the condition of the conditional still
    does not count.
  - **`port-shape`** (issue #91). Signal 2 now treats a documented `Container name:` that is in
    `PortShapeInput.platformOwnedNames` as registered, as signal 3 already did. A port doc that names
    a container the platform registers no longer gets a `container-name-unregistered` finding that no
    edit to the doc could clear.

- 453b25b: A new instance's root `package.json` declares `worker`, so the separate worker tier is started
  with `pnpm run worker` from the instance root, beside `pnpm run start` for the API, and the
  instance README's command block names it. The backend
  member has always declared `worker`, and the queue-consumer documentation tells an operator to
  split the consumers into their own process with it, but the root forwarded `start` and not
  `worker`. An instance scaffolded before this release has no root `worker`: run
  `pnpm -C backend run worker`, which is the same command, or add
  `"worker": "pnpm -C backend run worker"` to the root `scripts`.
- 46de85c: `endora new module` writes its tests beside their subjects instead of under `test/unit/`: `src/backend/manifest.test.ts` (was `test/unit/manifest.test.ts`; not `src/manifest.test.ts`, which the manifest generator refuses as a sibling of the root manifest) and, with `--admin`, `src/admin/index.test.ts` (was `test/unit/admin-contributions.test.ts`), which is type-checked by a new `tsconfig.ui.test.json` (the Node types it reads bundles with, in a program of its own) while `tsconfig.ui.json` keeps `types: []` and now excludes the tests — the layout issue #566 gave the existing modules. The emitted `vitest.config.ts` collects `src/**/*.test.ts` only. A module package has no `test/` directory, and a test there is in no type-check program — `tsconfig.json` includes `src/**/*` alone. A package scaffolded earlier is unaffected; to have its `test/unit/` files type-checked, move each under `src/` beside its subject (never as a sibling of `src/manifest.ts`), re-point its relative imports, and drop `test/**/*.test.ts` from the `include` list in its `vitest.config.ts`.
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [e64ed74]
- Updated dependencies [50338a6]
- Updated dependencies [0e33ca9]
- Updated dependencies [22604fa]
- Updated dependencies [0e33ca9]
- Updated dependencies [9ff8307]
- Updated dependencies [0e33ca9]
- Updated dependencies [07f3764]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [ea892d5]
- Updated dependencies [678fed1]
- Updated dependencies [dcbd154]
- Updated dependencies [a76d6ee]
- Updated dependencies [22604fa]
- Updated dependencies [9a38360]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [bdef54c]
- Updated dependencies [1b4f2b7]
- Updated dependencies [d560d58]
- Updated dependencies [dd6deb2]
- Updated dependencies [3f697a3]
- Updated dependencies [df0a90e]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [c73366c]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
  - @endora-commerce/contracts@0.109.0

## 0.108.0

### Patch Changes

- Updated dependencies [0bd5a2b]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
- Updated dependencies [9434cbc]
- Updated dependencies [87ac085]
- Updated dependencies [87f673d]
- Updated dependencies [ad341ed]
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
- Updated dependencies [eda7da8]
- Updated dependencies [359ee2b]
- Updated dependencies [8f0fd0e]
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [6177c81]
- Updated dependencies [2effab9]
- Updated dependencies [c8b20f6]
- Updated dependencies [29180cd]
- Updated dependencies [0f09369]
- Updated dependencies [52884d6]
- Updated dependencies [0071cd7]
- Updated dependencies [3e949eb]
- Updated dependencies [403ccc1]
- Updated dependencies [2b8bd26]
- Updated dependencies [8a2fc1b]
- Updated dependencies [ec14b96]
- Updated dependencies [a4cd906]
- Updated dependencies [5bddd11]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0

## 0.107.0

### Patch Changes

- 34a9d8f: `endora generate` — and so `pnpm run setup` and `pnpm run upgrade`, which run it — now declares
  and installs a module of this release that an installed module requires and the instance does
  not declare yet. Before, an instance upgraded to a release in which an installed module gained a
  dependency on a newly published module package kept only the packages it already declared, and
  the backend refused to start with `ReducedDeploymentError` naming the missing module.

  The step reads the `dependencies` and `acknowledgedDependencies` of every installed module's
  manifest. A module that is not installed, not carried by the platform package and not declared
  in `omittedModules` by every deployment's `apps/<deployment>/divergence.ts` is looked up in the
  CLI's release index; when a package of the release carries it, that package is added to the
  root `package.json` `dependencies` — in place, at the range the platform is declared at, with
  the operator kept (exact stays exact, `^` stays `^`) — and `pnpm install` runs before the
  artefacts are rendered. This repeats until nothing is missing. A run with nothing missing writes
  nothing and runs nothing; `--dry-run` reports what it would declare; a failed install exits 2
  with the manifest already declaring the package, so running `pnpm run setup` again continues. A
  required module that no package of the release carries is named and left alone.

  The release index the CLI writes at build (`dist/release-index.json`) now carries a `moduleId`
  for every module package; an index written by an older build still reads. `GenerateResult` gains
  `declared`, `unlisted` and `releaseIndexError`, and `GenerateOptions` gains `releaseIndexFile`,
  `run` and `echo`.

- Updated dependencies [fcf4d09]
- Updated dependencies [70bb5e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [4f9daef]
- Updated dependencies [5865c59]
- Updated dependencies [7d2d00f]
- Updated dependencies [e9a92b9]
- Updated dependencies [d76291d]
- Updated dependencies [1525d86]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/contracts@0.107.0

## 0.106.0

### Minor Changes

- fc23f9e: An operator can add rules to a sales channel's `robots.txt`: **Settings → SEO → Custom robots.txt instructions**.

  The text is appended to the rules the storefront generates itself — after them, separated by one
  blank line — for all sales channels or per channel. The generated rules (the closed address
  families and the `Sitemap:` line) are unchanged and cannot be edited or removed from the Settings
  screen. With no text, `robots.txt` is byte for byte what it was. Resetting the setting removes the
  text. A saved change is served within about two minutes.

  The text is served as written: every character is kept, in order. Two things about line breaks
  are made uniform — every line break is served as a line feed (`LF`), whether it was saved as `LF`,
  `CRLF` or `CR`, and the file ends with exactly one — and one byte order mark (`U+FEFF`) at the
  very start of the text is not served, because a crawler does not recognise the line it is
  attached to. Nothing in the text is validated.

  The generated lines cannot be changed, but their effect on one crawler can: a group written for a
  crawler by name replaces the `*` group for that crawler. Repeat the generated rules in such a
  group if they should still apply to it. Indexing does not depend on it — the pages those rules
  close declare `noindex` themselves.

  **`robots.txt` does not take pages out of search results.** It controls what a crawler may fetch.
  To keep a storefront out of search use _Default robots_ = `NOINDEX`, and do not add `Disallow: /`
  on top of it: a crawler that may not fetch a page never reads its `noindex`. The setting's
  description says so, in English and in Polish.

  A text may be at most **64 KiB** (65 536 bytes of UTF-8). A larger one is refused when saved, with
  `400` `SEO_CRAWLER_TEXT_TOO_LARGE` and a message naming the limit, and the stored text is kept.

  **`/robots.txt` on the reference storefront is no longer a build-time file.** It is rendered per
  request, for the request's sales channel:

  - `200` with the generated rules and the channel's text; `Content-Type: text/plain; charset=utf-8`,
    `Cache-Control: public, max-age=60`, `Vary: X-Sales-Channel`, `X-Endora-Crawler-Files: 1`. Before,
    the file was prerendered and sent with `Cache-Control: public, max-age=0, must-revalidate` and
    `Content-Type: text/plain`;
  - the generated rules alone while the `seo` module is switched off, and against a backend that
    does not have this feature;
  - **`503` with `Retry-After: 120`** when the channel's text cannot be read and the storefront
    process has never read it — rather than a file that silently omits the operator's rules. A
    process that has read the text once goes on serving that version for as long as the backend
    cannot be reached. A storefront started while its backend is down therefore answers
    `robots.txt` with `503` until the backend is back; pages are unaffected;
  - `GET /robots.txt?part=system` answers the generated rules alone, without the route asking the
    backend, and is sent with `Cache-Control: no-store`.

  **If a reverse proxy or a CDN stands in front of a storefront that serves more than one sales
  channel**, check two things, because the file now differs per channel and the channel is named by
  the `X-Sales-Channel` request header: the proxy must set that header itself, per host, and not
  pass through a value a visitor sent; and a shared cache that ignores `Vary` on such a header must
  include it in its cache key or not cache `/robots.txt`. In nginx that is one line in the
  storefront's `location` block — `proxy_set_header X-Sales-Channel "<this host's channel code>";`
  for a multi-channel deployment, or `proxy_set_header X-Sales-Channel "";` to drop the header on a
  single-channel one, which is otherwise unaffected. The `nginx.example.conf` an instance was
  scaffolded with does not carry the line; this repository's `deploy/nginx.example.conf` now shows
  both, commented.

  The origin in the `Sitemap:` line is still `NEXT_PUBLIC_SITE_URL` as inlined at build time.

  What is new, by package:

  - `@endora-commerce/mod-seo` declares the multi-line setting `seo.robots_txt_custom` (default
    empty) with its name and description in `en` and `pl`; serves the public, channel-resolved
    `GET /api/v1/storefront/seo/crawler-files`
    (`{ "data": { "index", "follow", "robotsTxtCustom", "llmsTxtAdditional", "shop": { "name" } } }`,
    `Cache-Control: no-store`, `503` `MODULE_DISABLED` while the module is off, and `500` — never
    an empty text — when a stored value cannot be served); and declares the error code
    `SEO_CRAWLER_TEXT_TOO_LARGE`. `llmsTxtAdditional` is always `""` in this release.
  - `@endora-commerce/contracts` exports `storefrontCrawlerFilesSchema`,
    `storefrontCrawlerFilesResponseSchema`, the types `StorefrontCrawlerFiles` and
    `StorefrontCrawlerFilesResponse`, `composeCrawlerFile(base, extra)` (the join described above),
    `CRAWLER_TEXT_MAX_BYTES` and `ERROR_CODES.SEO_CRAWLER_TEXT_TOO_LARGE`. The schemas drop members
    they do not know.
  - `@endora-commerce/contracts` and `@endora-commerce/mod-settings`: `SettingWriteValidationInput`
    gains **`proposedValue`** — the value a settings write proposes, beside the per-channel
    projection it already carried. An all-channels write reaches no channel that has a value of its
    own, so on an instance where every channel has one the proposed value was in no channel's
    projection, and a validator whose rule is about the value itself could not see it. A module that
    contributes a `SettingWriteValidator` needs no change; code that _constructs_ a
    `SettingWriteValidationInput` (a test calling a validator directly) must now supply the member.
  - `@endora-commerce/cli`: the storefront that `endora new storefront` writes serves `robots.txt`
    as described above.

  **An existing storefront is not changed by upgrading, and until it is updated it ignores the
  setting**: its `robots.txt` stays the file it was built with, and the Settings screen shows a text
  nothing serves. To take the feature, apply these changes from the reference storefront to the
  storefront project, keeping any edits of your own:

  - **delete** `app/robots.ts`. It must go, and nothing will tell you if it has not: with both it
    and `app/robots.txt/route.ts` present, Next builds without a warning, goes on serving the old
    build-time file and never reaches the new route. The build's route list shows which one won —
    `○ /robots.txt` is the old file, `ƒ /robots.txt` is the new route;
  - **add** `app/robots.txt/route.ts` — the route;
  - **add** `lib/seo/robots-txt.ts` — what the route answers, and when it answers `503`;
  - **add** `lib/seo/robots-system-rules.ts` — the generated rules, moved out of `app/robots.ts`
    unchanged. **If you edited the `disallow` list in your `app/robots.ts`, carry your edits into
    `ROBOTS_SYSTEM_RULES` here**;
  - **replace** `lib/seo/crawler-policy.ts` with the new version. It now reads the crawler files as
    well as the default robots policy, and gives up a backend read that a frozen process left
    hanging instead of waiting on it for ever. If the project does not have this file yet, it has
    not taken the _Default robots_ feature either — add the file, and see that release's notes for
    `middleware.ts` and `app/layout.tsx`;
  - **edit** `app/reserved-segments.ts`: add `'robots.txt'` to `RESERVED_TOP_LEVEL_SEGMENTS`, and add
    the same entry to the deployment's `cms.reserved_slug_segments` setting if you maintain one;
  - in `test/seo/route-declarations.test.ts`, if you copied it, replace the import of
    `'../../app/robots'` with `ROBOTS_SYSTEM_RULES` and `robotsSitemapUrl` from
    `'../../lib/seo/robots-system-rules'`, as the reference's version does.

  `lib/seo/robots-txt.ts` imports `composeCrawlerFile` from `@endora-commerce/contracts/seo`, so
  **the storefront project needs `@endora-commerce/contracts` at this release or later** — unlike
  the _Default robots_ files, which needed no upgrade. `middleware.ts` and `app/layout.tsx` do not
  change in this release. Then rebuild the storefront;
  `curl -sI https://<your shop>/robots.txt | grep -i x-endora-crawler-files` shows the header once
  the new route is serving.

  The reference storefront's tests for these files (`test/seo/robots-system-rules.test.ts` with its
  fixture `test/seo/__fixtures__/robots-before.txt`, `test/seo/robots-txt-route.test.ts` and the
  additions to `test/seo/crawler-policy.test.ts`) are optional to copy. The fixture is the
  reference's own generated rules with `http://localhost:3000` as the origin; a project that edited
  its list edits the fixture to match.

- 4be4642: The storefront serves an `llms.txt` per sales channel, and an operator can add to it: **Settings → SEO → Additional llms.txt content**.

  **For an operator.** `/llms.txt` is a plain-text file that tells AI assistants what a shop is and
  where its public pages are. The storefront now serves one for each sales channel: a part it
  generates — the shop's name, links to the home page, the catalog, search, the blog and the contact
  page, and the sitemap — followed by the text you save in the new setting. The setting is empty by
  default, takes a value for all sales channels and a value per channel like any other, and holds at
  most 64 KiB, the limit of the `robots.txt` instructions. A saved change is served within about two
  minutes. The addresses in the generated part use the storefront's one public origin
  (`NEXT_PUBLIC_SITE_URL`, fixed when the storefront is built), as the sitemap does: a storefront
  that serves several sales channels names that origin in every channel's file, with each
  channel's own shop name.

  Two things to know before relying on it:

  - **A sales channel whose _Default robots_ is `NOINDEX` has no `llms.txt`.** The storefront answers
    `/llms.txt` with "not found" there, whatever the setting holds: a shop that asks search engines
    to stay away does not invite AI assistants in. The text is kept and is served again when the
    channel allows indexing. `robots.txt` is unaffected — it stays open on such a channel, as before.
  - **Switching the `seo` module off withdraws the file**, with the _Default robots_ policy and the
    custom `robots.txt` instructions. The module's description and its activation setting now say so.

  Below the field there is a preview, the same as the one beside _Custom robots.txt instructions_:
  one block that is the file, your lines marked inside it, under a heading that reads _llms.txt as
  served now_ or _llms.txt after saving_. On a `NOINDEX` channel it says _llms.txt is not served_,
  with the reason, in place of the block. The messages for a storefront that cannot be reached, has
  no address configured or did not confirm that it serves the file are the ones the `robots.txt`
  preview shows, and the request the backend makes for it is bound the same way — one `GET
<origin>/llms.txt?part=base`, no redirect followed, three seconds, 512 KiB, `text/plain` only,
  nothing of the administrator's request in it. As before, private and loopback addresses are not
  refused, and this preview tells a holder of `settings:read` slightly more about a configured
  address than the `robots.txt` one does: a `404` without the storefront's header is reported as
  "did not confirm that it serves llms.txt" rather than as "could not be reached", so an address
  where some HTTP server answers can be told from one where nothing does.

  No migration, no new environment variable, no new permission.

  The `seo` bundles also gain the name of the settings group and the name and description of the
  _SEO enabled_ setting, in English and Polish (`settingGroups.seo.name`,
  `settingLabels.seo.enabled.*`).

  **`robots.txt` no longer depends on _Default robots_ being readable.** A _Default robots_ value
  that is not one of the four choices — which takes a row written around the settings API — made
  `GET /api/v1/storefront/seo/crawler-files` answer `500`, so a storefront that had just started
  answered that channel's `robots.txt` with `503`, although the file has never depended on that
  setting. The endpoint now answers, and names what it could not read (below). Such a channel keeps
  its `robots.txt`; its `llms.txt`, which does depend on the setting, answers `503` until the value
  is repaired by saving _Default robots_ again. A storefront that has not been updated benefits
  too: its `robots.txt` is served as well.

  **In `@endora-commerce/contracts`.**

  - `storefrontCrawlerFilesSchema` gains an optional member, **`unreadable`**: the names of the
    members the backend could not read from what is stored — `CRAWLER_FILES_UNREADABLE_POLICY`
    (`'policy'`: `index` and `follow` are then both `false` and mean "not known") and
    `CRAWLER_FILES_UNREADABLE_LLMS_TXT` (`'llmsTxtAdditional'`: that member is then `''` and means
    "not known"). It is absent when everything was read. **Additive**: a consumer that does not read
    it is unaffected unless it reads `index`, `follow` or `llmsTxtAdditional` from this endpoint, in
    which case it should treat a named member as unknown rather than as its value. Unreadable
    `robots.txt` instructions still fail the whole answer with `500`.
  - `llmsTxtAdditional` now carries the channel's saved text; it was always `''`.
  - `GET /api/v1/admin/seo/crawler-files/preview?file=llms` now answers; it answered `400`. The
    `not-served` state means the storefront answered `404` **with** the `X-Endora-Crawler-Files`
    header — no file for that channel; a `404` without the header is `storefront-outdated`, with no
    `base`.

  **For a custom storefront.** To be previewed, `/llms.txt?part=base` answers the generated part
  alone, as `text/plain`, with `X-Endora-Crawler-Files: 1`; a channel with no file answers `404` with
  the same header. Answer `503` rather than a file while `unreadable` names `policy` or
  `llmsTxtAdditional`.

  **In `@endora-commerce/cli`.** The storefront that `endora new storefront` writes serves
  `/llms.txt` as described above.

  **An existing storefront is not changed by upgrading, and until it is updated it has no
  `llms.txt`**: the Settings screen shows the text, the preview says that the storefront did not
  confirm that it serves the file, and nothing serves it. To take the feature, apply these changes
  from the reference storefront to the storefront project, keeping any edits of your own. They
  assume the project has already taken the _Default robots_ and _Custom robots.txt instructions_
  changes that the other entries of this release describe — `lib/seo/crawler-policy.ts`, `lib/seo/robots-txt.ts`,
  `lib/seo/robots-system-rules.ts`, `lib/seo/robots-directive.ts` and `app/robots.txt/route.ts`
  exist, and `app/robots.ts` is deleted. If not, apply those entries first.

  - **add** `app/llms.txt/route.ts` — the route;
  - **add** `lib/seo/llms-txt.ts` — what the route answers, and when it answers `404` and `503`;
  - **add** `lib/seo/llms-txt-base.ts` — the generated part. It lists `SITEMAP_STATIC_ROUTES` from
    your `app/sitemap.ts`; **if you changed that list, give each of your routes a title in
    `LLMS_TXT_PAGE_TITLES`**, and name in `LLMS_TXT_CONDITIONAL_PAGES` any of them that can answer
    "not found";
  - **add** `lib/seo/llms-txt-pages.ts` — whether a conditional page is served right now (today:
    the blog), remembered per channel by the cache `lib/seo/crawler-policy.ts` exports;
  - **add** `lib/seo/crawler-file-response.ts` — the headers and the temporary failure the two files
    share;
  - **replace** `lib/seo/robots-txt.ts` and `lib/seo/crawler-policy.ts` with the new versions. The
    first now takes its headers from `crawler-file-response.ts`; the second reads `unreadable` and exports the channel cache the page question uses;
  - **edit** `lib/seo/robots-directive.ts`: `isDocumentPath` must answer `false` for `/llms.txt`, as
    the reference's version does. **Do not skip this one**: without it the storefront still serves
    the file, but while the backend is unreachable it answers `/llms.txt` with the outage page
    instead of the last version it knew;
  - **edit** `app/reserved-segments.ts`: add `'llms.txt'` to `RESERVED_TOP_LEVEL_SEGMENTS`, and add
    the same entry to the deployment's `cms.reserved_slug_segments` setting if you maintain one;
  - **make sure there is no `public/llms.txt`.** A file there is served instead of the route — for
    every channel, with no operator text, and on a channel set to `NOINDEX` — and neither the build
    nor the server says so. `curl -sI https://<your shop>/llms.txt | grep -i x-endora-crawler-files`
    shows the header when the route is the one answering.

  `middleware.ts` and `app/layout.tsx` do not change in this release. The new files import
  `composeCrawlerFile` from `@endora-commerce/contracts/seo`, so the storefront project needs
  `@endora-commerce/contracts` at this release — as the custom `robots.txt` instructions, another
  entry of this release, already require. Then
  rebuild the storefront — the build's route list shows `ƒ /llms.txt`.

  The reference storefront's tests for these files (`test/seo/llms-txt-base.test.ts`,
  `test/seo/llms-txt-route.test.ts`, and the additions to `test/seo/crawler-policy.test.ts`,
  `test/seo/robots-txt-route.test.ts`, `test/seo/middleware-robots.test.ts` and
  `test/seo/middleware-effect.test.ts`) are optional to copy.

- be99bb5: The Settings screen previews the `robots.txt` a sales channel's storefront serves, and a module can now contribute beside a setting it declared.

  **For an operator.** Below **Settings → SEO → Custom robots.txt instructions** there is now a
  preview of the file the selected sales channel's storefront serves, as **one block that is the
  file**: the lines the storefront generates, labelled read-only, then a blank line, then your own
  lines, marked with a bar and a label. With nothing unsaved the heading reads _robots.txt as served
  now_. As you type, the block follows the field and the heading becomes _robots.txt after saving_ —
  the file the storefront will serve once you save; until then it keeps serving the previous version.
  Under **All channels** you pick the channel to preview, and the preview names the channels that
  have a value of their own and are therefore not affected. On a channel whose _Default robots_ is
  `NOINDEX` it says that `robots.txt` stays open on purpose, and warns when your text forbids every
  crawler to fetch anything. An administrator who may read settings but not change them sees it too,
  and one who may not list sales channels is shown the system default channel. Nothing the storefront
  serves changes when you preview.

  The setting's description above the field is shorter: the preview now shows what the description
  used to explain.

  The generated rules are not copied into the backend or the Admin UI: each time, the backend asks
  the channel's storefront for them. So **the storefront must be reachable from the backend at the
  address the channel is configured with** — the channel's **Storefront URL** setting, else
  `STOREFRONT_BASE_URL`. When it is not, the preview says so and shows your text on its own; saving is
  never blocked. The three messages and what to do about each:

  - _The storefront could not be reached_ — no answer within three seconds, a refused connection,
    an error, a redirect, or an answer that is not a plain-text file. Check that the storefront runs
    and that the configured address is the one it answers at itself. The server log line
    `seo: the crawler-file preview could not show the storefront’s part` carries the reason.
  - _This sales channel has no storefront address configured_ — set **Storefront URL** for the
    channel, or `STOREFRONT_BASE_URL`.
  - _This storefront did not confirm that it supports custom instructions_ — it answered without the
    `X-Endora-Crawler-Files` header. Usually the storefront was scaffolded from a release before these
    settings existed: it serves only its generated rules and ignores both the custom instructions and
    _Default robots_. A proxy that strips the header, or a storefront updated only in part, looks the
    same. A matching notice now appears on the _Default robots_ row, so a shop is not believed to be
    out of search while its storefront may be ignoring the setting. Update the storefront's files as
    the notes of the release that introduced those settings list, and check that the header arrives.

  What the backend sends is one request per preview: `GET <origin>/robots.txt?part=system`, to the
  origin of the configured address only, with the channel's code in `X-Sales-Channel`. It follows no
  redirect, waits at most three seconds, reads at most 512 KiB, accepts only `text/plain`, sends no
  cookie or credentials, and stores nothing. A path or query in the configured address is not used.
  Private and loopback addresses are **not** refused, because an instance's own storefront is
  routinely reached at one; who may point a channel at an address is whoever holds `settings:write`,
  as before.

  No migration, no new setting, no new environment variable, no new permission.

  **For a module author: `settings.setting.after`.** `AdminZoneNameSchema` has a new member, mounted
  by the Settings screen once per setting row, below the field. Contribute to it to show what a
  setting you declared amounts to — a preview, a consequence, a warning:

  ```ts
  import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

  export const contributions: AdminContributions = {
    zones: [
      zoneComponent('settings.setting.after', () => import('./zones/FooterNotePreview.js'), {
        match: { settingCode: 'your_module.footer_note' },
        requiredPermission: 'settings:read',
      }),
    ],
  };
  ```

  The component receives `SettingsSettingAfterZoneProps`: `settingCode`, `ownerModule`,
  `channelCode` (the sales channel being edited, or `null` for the all-channels value), `draftText`
  (the text in the field **now**, saved or not, for a `string` setting; `null` for every other value
  type) and `dirty`. Narrow with `match` on `settingCode` or `ownerModule` — an unmatched
  contribution's chunk is never fetched. The props go one way: a contribution cannot change the
  value or hold up the row's save, and it should say in words when what it shows is not saved yet.
  The zone is not mounted for a `secret` setting, so a contribution never receives a secret's draft.
  A contribution vanishes with its module, and a failing one does not take the row with it.

  **If you render `SettingRowEditor` yourself.** `@endora-commerce/mod-settings`' row editor now
  mounts a zone, so it must be rendered under `AdminContributionsProvider` and the session
  providers, as every host screen that mounts a zone is. The Admin UI already does; a test that
  renders the row or `SettingsPage` on its own needs the providers around it.

  **In `@endora-commerce/contracts`.** New: `adminCrawlerFilePreviewQuerySchema`,
  `adminCrawlerFilePreviewResponseSchema`, `adminCrawlerFilePreviewSchema`,
  `adminCrawlerFilePreviewStateSchema`, `adminCrawlerFileSchema`, their inferred types, and
  `CRAWLER_FILES_CAPABILITY_HEADER` (`X-Endora-Crawler-Files`) — the response header by which a
  storefront says it serves crawler files the current way. A custom storefront that implements
  `?part=system` should send it; without it the preview treats the storefront as outdated. The
  endpoint is `GET /api/v1/admin/seo/crawler-files/preview?file=robots&salesChannelCode=<code>`,
  gated by `settings:read`. `salesChannelCode` is optional and means the system default channel; the
  answer names the channel it is about. `file=llms` is declared in the schema and answers `400` until
  `llms.txt` is served.

  `@endora-commerce/mod-seo` now declares `lucide-react` as an optional peer dependency, as the other
  module packages with an admin surface do; an application that has the Admin UI already has it.

  **In `@endora-commerce/cli`: `check:channel-resolution` no longer reports a header that is sent.**
  The rule's first signal flags every `x-sales-channel` string literal, because a module must not
  read that header from a request — the resolver does. A module that makes a request of its own to
  another server and names the sales channel in it was reported as well. The key of an object literal
  under a `headers:` property — `fetch(url, { headers: { 'X-Sales-Channel': channel.code } })` — is
  now exempt, as a CORS policy's `allowedHeaders` array already was. What stays reported: an
  element access on a headers object, a `.get(...)` argument, the name held in a constant, a
  computed key, a destructuring declaration, and a destructuring _assignment_
  (`({ headers: { 'x-sales-channel': code } } = request)`, also as the variable of a `for…of` or
  `for…in`), which has the exempted shape and is refused by its position.

- ddc9382: A sales channel's storefront can be taken out of search engines with one setting: **Settings → SEO → Default robots**.

  The setting offers `INDEX, FOLLOW` (the default), `NOINDEX, FOLLOW`, `INDEX, NOFOLLOW` and
  `NOINDEX, NOFOLLOW`, for all sales channels or per channel. For a channel whose value restricts
  something, the storefront adds the directive to what it serves for that channel: an
  `X-Robots-Tag` header on pages (not-found pages and the offline page included), on
  `/sitemap.xml`, on `/_next/image` and on the files under `public/`, and one extra
  `<meta name="robots">` in the `<head>` of the pages it renders for a request. Not-found pages
  and the statically built `/offline` page carry the header without the extra element — both
  already declare `noindex, nofollow` themselves — and redirects declared in `next.config.js`
  and the files under `/_next/static` carry neither. It only adds restrictions — a page that
  declares `noindex` for itself keeps its own tag — and `robots.txt` is not changed. With the
  default nothing is added. A saved change is in force on the storefront within a minute or two.

  **Switching the `seo` module off withdraws the directive**, so a channel set to `NOINDEX` becomes
  indexable again until the module is switched back on. The stored value is kept.

  What is new, by package:

  - `@endora-commerce/mod-seo` declares the setting `seo.default_robots`, serves the public,
    channel-resolved `GET /api/v1/storefront/seo/robots-policy` (`{ "data": { "index", "follow" } }`,
    `Cache-Control: no-store`, `503` `MODULE_DISABLED` while the module is off, and `500` — never
    a permissive answer — when the stored value is not one of the four choices), and declares two
    command-palette actions: `open-seo` (`catalog:write`) and `open-search-engine-robots`, which
    opens the Settings screen for holders of `settings:read`.
  - `@endora-commerce/contracts` exports `storefrontRobotsPolicySchema`,
    `storefrontRobotsPolicyResponseSchema` and the types `StorefrontRobotsPolicy` and
    `StorefrontRobotsPolicyResponse`. The schema drops members it does not know, so a later
    release can add one without an older consumer refusing the answer.
  - `@endora-commerce/cli`: the storefront that `endora new storefront` writes reads the policy
    and applies it. Its middleware now runs for every path except `/_next/static` (it used to skip
    public files, `/sitemap.xml`, `/robots.txt`, `/manifest.webmanifest` and `/_next/image`); for
    those paths it only adds the header. Measured on the reference storefront, that costs a public
    file about one millisecond. A storefront that already knows a channel's policy never waits
    more than a fraction of a second for a refresh; only the first read after a start is waited
    for, up to two seconds, once.

  **An existing storefront is not changed by upgrading, and until it is updated it ignores the
  setting.** `endora new storefront` copies the reference once and the project owns it afterwards.
  With an upgraded backend and an older storefront the Settings screen shows _Default robots_ and
  nothing acts on it — a channel set to `NOINDEX` stays indexable. To take the feature, copy these
  four files from the reference storefront into the storefront project, keeping any edits of your
  own. They import nothing from a package that an earlier storefront does not already have, so
  **no dependency has to be upgraded for them to build and run**:

  - `lib/seo/crawler-policy.ts` — new: reads the policy, caches it for a minute per channel, and
    keeps the last value it read while the backend cannot be reached;
  - `lib/seo/robots-directive.ts` — new: what the policy puts on a response;
  - `middleware.ts` — changed: the policy read, the response header, the request header for the
    layout, and the widened `config.matcher`;
  - `app/layout.tsx` — changed: renders the extra `<meta name="robots">` in both documents it
    returns. Do not move the directive into the layout's `metadata` export: a page's own `robots`
    replaces a layout's there, so it would be dropped on every page that declares one.

  Then rebuild the storefront. `curl -sI https://<your shop>/ | grep -i x-robots-tag` shows the
  header once a restricting value is saved.

  The reference storefront's tests for these files (`test/seo/crawler-policy.test.ts`,
  `robots-directive.test.ts`, `middleware-robots.test.ts`, `middleware-effect.test.ts`,
  `layout-robots.test.ts`, `layout-outage-render.test.tsx` and
  `test/conformance/robots-directive.spec.ts`) are optional to copy. One of them,
  `crawler-policy.test.ts`, compares the storefront's own check of the answer with the published
  schema and therefore needs `@endora-commerce/contracts` at this release or later in the
  storefront project; nothing else does.

  Two limits are stated in the module's documentation: files the backend serves (product images
  and other uploaded media) carry no `X-Robots-Tag`, and a storefront that starts while its backend
  is unreachable serves pages without the default directive until its first successful read.

### Patch Changes

- ca6fef6: The storefront that `endora new storefront` writes shows its "Built with ❤️ using Endora Commerce" credit as the last line of the footer.

  The credit used to sit inside the copyright row, between the company details and the legal links.
  It is now a row of its own under everything else the footer renders — the columns, the copyright
  row and whatever a module adds through the `footer.bottom` and `footer.copyright` hooks — centred,
  on one line while the width allows it, with the Endora Commerce mark beside the product name. The
  link and its UTM parameters are unchanged.

  **An existing storefront is not changed by upgrading.** `endora new storefront` copies the
  reference once and the project owns it afterwards; to take this layout, apply the same edit to
  `components/Footer.tsx` in the storefront project.

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0

## 0.105.0

### Patch Changes

- 1ba6b26: An instance can switch the account-wide administrator password limit off, by environment variable.

  The account-wide limit — twenty wrong passwords for one account from all addresses that are not a
  known device — assumes the password is a secret. On an instance that publishes an administrator
  password on purpose, a public demo, every visitor is a first-time device, so anybody could keep all
  of them out of the account with twenty wrong passwords and a few more each half hour.

  `ADMIN_AUTH_ACCOUNT_WIDE_LIMIT=off` in the backend's environment switches off the account-wide
  count of wrong **passwords** and nothing else: the limit per address on one account, the limit per
  known device, both limits on second-factor codes and the delays are unchanged, and an attempt that
  arrives with no client address is still counted for the account. It is read once at start, it is
  not a Setting and cannot be changed from the Admin UI, and while it is off the backend logs
  `account-wide administrator attempt limit is OFF — intended for demo instances with published
credentials` on every start. Any value other than `off` leaves the limit on.

  Do not set it on an instance whose administrator passwords are not public. Without the variable
  nothing changes.

  A scaffolded instance can set it too: the compose file `endora new instance` writes forwards
  `ADMIN_AUTH_ACCOUNT_WIDE_LIMIT` to the backend, and its `.env.example` lists it, empty.

- 964ada7: Catalogue blocks on a CMS page are part of the server-rendered HTML. `ProductGrid`,
  `ProductSlider`, `ProductCard`, `CategoryList` and `CategoryGrid` used to fetch their own data
  from an effect, so the document a crawler, a link preview or a browser without JavaScript received
  held a skeleton and no product or category at all.

  Each block now declares the data it needs, and the application rendering the page resolves it on
  the server:

  - `@endora-commerce/cms-components/utils/catalog-block-data` (new, importable from a Server
    Component) exports `collectCatalogBlockDataRequests(documents)`, `resolveCatalogBlockData(requests,
source)` and `catalogBlockDataKey(request)`. The resolver reads each distinct product, listing
    and the category tree once, in parallel with a bound of six, and leaves a failed read out so
    that only its block degrades.
  - `CatalogPreviewProvider` takes a new optional `data` prop — the resolved answers — and its
    `api` prop is now optional. With `data` present a block renders from it during the server
    render and during hydration: it does not fetch on mount and never shows its loading state. A
    request with no answer renders the block's existing empty state.
  - Without `data` nothing changes: the admin page builder still passes `api`, and a block with
    neither still fetches from an effect and shows its skeleton meanwhile.

  All of it is additive; no existing prop or export changed meaning.

  The storefront `endora new` writes does the resolving: `components/CatalogBlockData.tsx` is a
  Server Component that `CmsPageRenderer` and `Hook` mount around their Page Builder trees, and
  `lib/page-builder/catalog-block-data.ts` reads through `lib/api/catalog` with the request's
  context, so a block shows the sales channel's catalogue in the request's language and, for a
  signed-in buyer, that buyer's prices — fetched `no-store`, as the product listing's are.
  `CmsPageRenderer` now requires a `ctx` prop for that reason.

  A storefront that already exists keeps the source it was created with. Upgrading
  `@endora-commerce/cms-components` alone changes nothing there — its blocks keep fetching in the
  browser as before — until it mounts the provider with `data`: copy the two files above and wrap
  the `PageBuilderRender` call sites as the reference storefront does. Other render sites of the
  reference storefront (blog post bodies, category page content, the megamenu and the consent
  messages) are not wrapped yet and behave as before.

- 0e34c8c: The instructions for adding a module package to an instance give a command that works. The README
  `endora new` writes into an instance said "Adding a module later is `pnpm add`", and
  `endora new-module` refused a dependency nothing provides with "`pnpm add <package>`". In the root
  of an instance — a pnpm workspace root whose `dependencies` are the module list — that command
  exits 1 under pnpm 9 with `ERR_PNPM_ADDING_TO_ROOT`, and under pnpm 10 writes a range, `^<version>`,
  beside packages the scaffold pinned exactly. Both now say
  `pnpm add -w -E <package>@<version>`, with the version the release's other packages are pinned at.

  Messages only: no command, option or exit code changes. An instance that already exists keeps the
  README it was created with; the form to use there is the same, and
  `docs/docs/upgrading-an-instance.md` § _Adding a module that is new in a release_ describes it.

- bdb823b: `demo reset` withdraws a demo that has been used, in one transaction, and refuses to delete
  financial records unless it is told to.

  **What was wrong.** `demo reset` exited 1 as soon as the demo buyer had placed one order on credit
  (`credit_limit_reservations_credit_limit_fk`) or saved one address (`addresses_organization_fk`).
  The refusal came after the demo payment methods, the delivery methods and the buyer were already
  gone, so checkout was left broken. A reset that did go through left the demo organisation's
  orders, carts and quote requests naming an organisation that no longer existed.

  **A reset is now one transaction** (`@endora-commerce/platform`). The dispatcher opens it, builds
  the composition over it and hands it to every module's demo body as that body's own
  `EntityManager`. A refusal anywhere in the run — the composition's withdrawal, a module's, a
  foreign key from a table of your own — changes nothing. `demo seed` is unchanged.

  - **Breaking for a module's `demo.reset` body and for a composition's `withdraw`**: write through
    the `EntityManager` you are handed (`em.nativeDelete`, `em.execute`), not through
    `em.getConnection().execute(…)`. The bare connection carries no transaction: the statement runs
    on a second connection, cannot see what the reset has already deleted, and waits on rows the
    reset has locked. `@endora-commerce/mod-catalog`'s reset and every statement of
    `@endora-commerce/demo-composition` were moved accordingly.
  - **Breaking for a demo composition**: declare `withdrawsInsideTransaction: true` on the object
    `createDemoComposition` returns. A reset over a composition that does not is refused before it
    starts — which is what happens to `@endora-commerce/demo-composition` 0.104 under this platform;
    the two are released in lockstep and the composition's peer range is the exact platform version.
  - The transaction is `REPEATABLE READ`, so what the reset counts and what it deletes are one
    snapshot; `lock_timeout` (60 s) and `idle_in_transaction_session_timeout` (120 s) are set on it;
    and while it runs, anything in its async context that asks the pool for a second connection is
    refused immediately with "a reset body wrote outside the reset transaction". A body that brings a
    database client of its own is ended by the idle bound instead of hanging.
  - Every refusal — the composition's, a module's, the database's (an integrity constraint, a
    snapshot conflict, a lock wait) — is printed as a message saying what refused and that nothing
    has been changed, without a stack. An unanticipated failure keeps its stack and says the same.
  - `DemoRunFailedError` says "nothing was changed" for such a run instead of telling the operator
    to clear half-written rows away.

  **What using the demo left behind is withdrawn first** (`@endora-commerce/demo-composition`):
  orders with their shipments, stock allocations (the stock they held is released) and credit
  reservations, return cases, carts, quote requests, shopping lists, comparisons, addresses, API
  keys, webhooks, sessions, two-factor enrolments, newsletter and push subscriptions, analytics
  events, price-list assignments, promotion uses (the usage counters they spent are given back),
  promotions restricted to that organisation, Sales Opportunities opened for it, and the accounts
  that joined it. **These rows are deleted, not re-pointed.** Only rows of the demo organisation
  are matched — it is found by the tax id the demo gives it — so another organisation on the same
  instance loses nothing, and neither does a row with no organisation, such as a guest's cart. The
  audit trail, the e-mail delivery log and administrators' notification history are kept.

  A module that is **switched off** does not exempt its rows: they are withdrawn when the module's
  tables exist, whether or not it is active. A reset with CRM off used to stop at `organizations`;
  it now completes, and leaves only CRM's three demo tags, which a reset with CRM on removes.

  **Breaking: the reset refuses when the demo organisation holds financial records.** It exits 1
  before deleting anything and prints how many of each it found. What counts:

  - a payment whose status is `paid`, `refunded` or `partially_refunded`;
  - an invoice of kind `invoice` or `correction`, or of any kind that carries a KSeF reference
    number or an external document reference, or that has an accounting-system row;
  - any row of `invoice_ledger_deliveries`, `invoice_ledger_document_maps` or
    `invoice_ledger_client_maps`;
  - a refund, and a refund settled against the credit limit (`credit_limit_return_topups`).

  A payment still `awaiting_payment`, `deferred` or `failed`, and a pro-forma invoice or delivery
  note with no external reference, do not count: they are what an order placement opens and are
  withdrawn with the order, so a demo on which orders were placed and nothing was paid resets
  without the flag. To delete the financial records with the rest:

  ```
  pnpm run cli demo reset --force-delete-financial-records
  ```

  The flag is read from that command line only — no environment variable, no setting — and forces
  nothing else: the production guard and every foreign key apply as before. An automated job that
  resets a used demo needs the flag on its command line.

  The reset also stops before touching anything when another organisation has been filed under the
  demo one — detach or delete the sub-organisation and run it again.

  New exports of `@endora-commerce/platform/demo`: `DemoResetRefusedError` (thrown by a composition
  to decline a reset; printed as its message, without a stack) and
  `DEMO_FORCE_DELETE_FINANCIAL_RECORDS_FLAG`. `DemoCompositionInput` gains the optional
  `deleteFinancialRecords`.

  `organizations`' own demo withdrawal now removes the invitations sent from the demo organisation
  and the sales representatives assigned to it before removing the organisation, and reports both
  counts beside `Organization`.

  Promotion counters: a redemption made before its promotion had a global limit bumped no counter,
  and nothing records that, so it is subtracted like the others; a real promotion's counter can end
  up lower than the real uses made since, never below zero.

  `@endora-commerce/cli`: the install and `new instance` closing messages mention the refusal and
  the flag beside `demo reset`.

  The getting-started, upgrade and CRM documentation pages say what the reset now does.

- 77a76a7: The `.gitignore` that `endora new` writes into an instance ignores the build output of the
  instance's documentation site. Building the site writes `docs/build/` and `docs/.docusaurus/`, and
  neither was ignored, so an instance that had built its docs and then ran `pnpm run upgrade` saw a
  diff of well over a hundred regenerated files instead of the `package.json` per member and the
  lockfile that `docs/docs/upgrading-an-instance.md` promises.

  An instance that already exists keeps the `.gitignore` it was created with. Add these two lines to
  it by hand:

  ```
  docs/build/
  docs/.docusaurus/
  ```

  If either directory is already committed, also run `git rm -r --cached docs/build docs/.docusaurus`
  once: git never ignores a file it tracks.

- d09cc6d: The admin route reader behind `check:action-route-permissions` reads registrations whose path is
  not a literal at the call site. A route registered through a `const` (`app.get(base, …)`), through
  a local helper's parameter (`patchRoute(url, …)`), as a `+` concatenation, as a member of a table
  declared in the file, with `app.route({ method, url, … })`, or with `.all` / `.head` / `.options`
  was not read as a registration at all, while the summary's `unreadable-paths` said `0`. Four admin
  routes in this repository were in no route record for that reason.

  A registration whose path still cannot be resolved is now reported in `RouteScanResult.unreadable`
  (file, line and the path as written) instead of being skipped, unless the part that was read
  already shows the path is outside `/api/v1/admin`. `unreadablePaths` is that list's length.

  `RouteScanInput.pathBindings` lets a caller supply the values of a path identifier no declaration
  in the file provides — a registrar mounted under a prefix it is handed.

  `requireAdmin('')` is read as `requireAdmin()`: the guard returns before checking anything when
  the code is empty, so the route is open to any administrator session and is reported that way.

  For `check:action-route-permissions` itself the verdicts are unchanged in this repository: one
  action now resolves at the `exact` level instead of `subtree`, to the same code.

- fee2de0: The storefront `endora new` writes credits the platform in its footer: "Built with ❤️ using Endora
  Commerce", where the product name links to `https://commerce.endora.software`. The link carries
  `utm_source=storefront`, `utm_medium=referral`, `utm_campaign=built-with` and `utm_content=footer`,
  and the URL is exported from `components/Footer.tsx` as `BUILT_WITH_URL`.

  A storefront that already exists keeps the source it was created with and does not gain the line.
  To remove it from a new one, delete the `<span>` that renders it in `components/Footer.tsx`.

- 8ca54eb: The storefront `endora new` creates asks for the delivery and payment methods of the sales channel
  the buyer is shopping.

  `listDeliveryMethods` and `listPaymentMethods` in `lib/api/methods.ts` called the backend with no
  request context, so no `X-Sales-Channel` header was sent. They take the context as a required
  argument now, and the checkout and the buyer's preferences page pass `(await getServerContext()).ctx`.

  A storefront that already exists keeps its source and does not receive this. On an instance with
  more than one sales channel it is then answered with the default channel's methods on every
  channel; the steps are in _Upgrading an instance_.

- ad4aa50: The storefront `endora new` creates tells the backend which sales channel an order is placed on.

  The storefront's order calls went out with no `X-Sales-Channel` header: they are made server-side,
  to the backend's own host, and did not forward the request context. Whatever channel the buyer was
  shopping, the backend resolved the system default for them. The storefront now forwards the
  context — and with it the header — on order placement, the order-total preview, one-click buy and
  its eligibility check, and "order again as a quote request".

  In `lib/api/orders.ts`, `placeOrder`, `previewOrderTotal` and `cloneOrderToQuote`,
  and in `lib/api/quick-order.ts`, `placeOneClickOrder` and `getOneClickEligibility`, take the request
  context as a required last argument; the checkout, order and product pages pass
  `(await getServerContext()).ctx`.

  A storefront that already exists keeps its source and does not receive this. It matters only on an
  instance with more than one sales channel; the steps are in _Upgrading an instance_.

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0

## 0.104.0

### Patch Changes

- 0dc258c: Two things about the questions `endora install` — and so `npx create-endora-commerce` — asks at a
  terminal.

  - **The administrator password is checked when it is given.** An instance refuses a password
    shorter than 12 characters, and the installer used to find that out at the step that creates the
    account — after the tree was written, the packages installed and the database migrated — so a
    short password cost the whole run. The wizard now says so and asks again at once, and a short
    `--admin-password` is refused with the other preconditions, before anything is written.
  - **The parts are checkboxes.** Where the terminal can redraw, the _Which parts should this machine
    run?_ list is moved through with the arrow keys, toggled with Space and accepted with Enter,
    instead of by typing row numbers. A terminal that cannot move its cursor (`TERM=dumb`) and input
    that is not a terminal keep the numbered list; every flag answers what it answered before.

- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
  - @endora-commerce/contracts@0.104.0

## 0.103.1

### Patch Changes

- 3198a66: The storefront this package scaffolds read the product list's pagination from a field the API does
  not send. The published shape is `{ cursor, hasMore, limit }`; the storefront declared and read
  `nextCursor`, which was therefore always `undefined`. Three things followed, and the third can
  take a shop offline:
  - `/catalog`, `/search` and `/c/<slug>` never offered a next page, so a shop with more products
    than one page showed only the first.
  - `/sitemap.xml` asked for the first page of products over and over until it had 5000 URLs, and
    listed those products many times each and none of the others.
  - **An unpatched storefront can stop answering every request when `/sitemap.xml` is requested.**
    When the first page of products comes back empty while reporting more — which the API does
    answer, when the first rows it pages over belong to another sales channel — the sitemap's loop
    had no exit and, served from the data cache, never yielded: one core at 100 % and no response
    to anything until the process is restarted. Any crawler can trigger it.

  A storefront created by `endora new` at this version or later carries the fix. **A storefront
  created earlier keeps its source through `endora upgrade`, which moves packages only, so it has
  to be patched by hand.** Five files; if yours has not been customised the edits are exactly:
  1. `lib/api/catalog.ts` — add `Pagination` to the `import type { … } from
'@endora-commerce/contracts'` list, and in `ListProductsResponse` replace the hand-written
     `pagination: { limit: number; nextCursor: string | null; hasMore: boolean; }` with
     `pagination: Pagination;`.
  2. `app/(catalog)/catalog/page.tsx` and `app/(catalog)/c/[slug]/page.tsx` — one line each:
     `nextCursor={products.pagination.nextCursor}` becomes
     `nextCursor={products.pagination.cursor}`. `components/Pagination.tsx` does not change.
  3. `app/page.tsx` — in the `listProducts(...).catch(...)` fallback, `nextCursor: null` becomes
     `cursor: null`.
  4. `app/sitemap.ts` — replace the whole `productUrls` function with:

     ```ts
     async function productUrls(ctx: Ctx): Promise<string[]> {
       const urls = new Set<string>();
       try {
         const asked = new Set<string>();
         let cursor: string | undefined;
         for (let pages = 0; pages < 100 && urls.size < PRODUCT_URL_LIMIT; pages += 1) {
           const page = await listProducts({ limit: 100, ...(cursor ? { cursor } : {}) }, ctx);
           for (const product of page.data) urls.add(absoluteUrl(`/p/${product.slug}`));
           const next = page.pagination.cursor;
           if (!page.pagination.hasMore || !next || asked.has(next)) break;
           asked.add(next);
           cursor = next;
         }
       } catch {
         // Short rather than a 500: the pages already walked are real URLs.
       }
       return [...urls].slice(0, PRODUCT_URL_LIMIT);
     }
     ```

     The loop is now bounded whatever the API answers: at most 100 requests, never the same cursor
     twice, and each product listed once.

  Then run `pnpm run typecheck` — after step 1 it reports any other place that still reads
  `nextCursor` — and rebuild and redeploy the storefront. If you cannot patch at once, restarting
  the storefront clears a hang, and it will recur on the next request for `/sitemap.xml` that meets
  an empty first page.

- @endora-commerce/contracts@0.103.1

## 0.103.0

### Minor Changes

- d0e76fd: Page Builder renderers a module package ships are generated, seeded and checked. `endora generate` adds one `@import` to the admin stylesheet for every installed module package that declares `./blocks.css`, and refuses a declared subpath whose file is missing. `endora new storefront` writes a storefront that discovers its installed modules' `./storefront` layers and block stylesheets at build time (`blocks:generate`, run by `dev` and `build`) and carries `lib/page-builder/local-blocks.tsx` for blocks the storefront renders itself. `endora install` adds, once, every module of the instance that publishes a storefront layer to the dependencies of the storefront it writes beside it. `endora check` gains `check:block-renderers`: a storefront layer imports only what it may and injects HTML only through `sanitizeRichHtml`, an e-mail layer stays React-free, `./blocks.css` is scoped to the module, and every renderer names a block the package's own manifest declares for that surface.

### Patch Changes

- 5afd004: The generated module reference pages give an operator command in the form an instance runs.
  The **Operator commands** table read `pnpm --filter backend run cli -- <module> <command>`, which
  is the form for a checkout of the Endora Commerce repository. In an instance the backend member
  is named `<instance>-backend`, so that command matches no project: pnpm prints `No projects
matched the filters` and exits `0` without running anything. The table now reads
  `pnpm run cli <module> <command>`, run in the root of the instance, and names the repository
  form once above it.
- bd70d67: A storefront written by `endora new storefront` or `endora install` runs its own `.tsx` tests again.
  The scaffold has no lockfile and declares `vitest ^4.1.11`, so a fresh install resolves Vite 8, which
  transforms with oxc and ignores the `esbuild` JSX option the storefront's `vitest.config.mts`
  carried: `pnpm test` failed on every test that renders JSX with _"Failed to parse source for import
  analysis … make sure to not set jsx to preserve"_. The packaged reference now declares the automatic
  JSX runtime for both transformers, so the tests run under Vite 7 and Vite 8 alike.

  An existing scaffolded storefront is repaired by adding
  `oxc: { jsx: { runtime: 'automatic', importSource: 'react' } }` beside the `esbuild` block in its
  `vitest.config.mts`.

- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
  - @endora-commerce/contracts@0.103.0

## 0.102.0

### Minor Changes

- 989d7a4: Add `endora upgrade [<version>]`, and declare it in every new instance as `pnpm run upgrade`.

  Run inside an instance, it moves every package of the release the CLI belongs to — the platform,
  every module, the admin shell, `@endora-commerce/contracts` — to one version (the registry's
  latest when none is named), in every member's `package.json` and in the storefront beside the
  instance, then runs `pnpm install`, the instance's `pnpm run setup` and `pnpm install` in the
  storefront. An exact pin stays exact and `^` stays `^`; a package the release does not carry (a
  module versioned outside the release, a third-party library) or a spec that is not a version
  range is left as written and named. Lockfile entries of release packages at another version are dropped so pnpm re-resolves the
  peers it installed by itself. Every precondition is checked before anything is written; a failing
  step exits with its own code and prints what is left; `--dry-run` reports and does nothing; an
  instance already at the version is told so and left untouched; a version older than the one
  installed is refused. `--storefront-dir <path>` and `--no-storefront` choose the storefront.

  Do not upgrade an instance with `pnpm update`: it leaves the exact `contracts` pin behind (two
  copies installed, one unmet-peer warning per module), cannot cross a minor release in `0.x`, and
  never moves an auto-installed peer. An instance created by `0.101.x` or earlier has no `upgrade`
  script; `pnpm add -D -w @endora-commerce/cli@<version>` and then `pnpm exec endora upgrade
<version>` upgrade it. The documentation page _Upgrading an instance_ has the details.

  `runUpgrade`, `rewriteRange`, `rewriteManifestText`, `pruneLockfile` and `compareVersions` are
  exported from the package root.

- 255b60b: The page builder's editor peer moves from `@measured/puck` to `@puckeditor/core`. Puck renamed
  its package at 0.21 (`npm install @measured/puck` now prints _"Puck has moved"_), and these
  packages now import `@puckeditor/core` 0.23 — the code, the types and the stylesheet
  (`@puckeditor/core/puck.css`).

  **What a consumer changes.** If your project declares the editor itself — an admin application
  that bundles `@endora-commerce/page-builder-admin`, `@endora-commerce/mod-cms` or any of the
  modules above, or a storefront rendering pages through `@endora-commerce/cms-components`:

  ```bash
  pnpm remove @measured/puck
  pnpm add @puckeditor/core@^0.23.0
  ```

  and rename the specifier in any import of your own (`'@measured/puck'` → `'@puckeditor/core'`,
  `'@measured/puck/puck.css'` → `'@puckeditor/core/puck.css'`). A project scaffolded with
  `create-endora-commerce` / `endora new instance` gets the new name at its root from this release
  on; an existing instance renames the one line in its root `package.json`. Leaving
  `@measured/puck` installed does not satisfy the peer — the two names are different packages —
  so a bundler resolves `@puckeditor/core` to nothing and the editor fails to build.

  **Stored content is unchanged.** Puck 0.21–0.23 changed no part of the page data shape: CMS
  pages, blocks, templates, blog bodies, e-mail templates, newsletter blocks and invoice templates
  persisted under 0.20 render and edit as they did, with no migration and no read-time adapter.

  **The editor looks and behaves as it did.** Three 0.21–0.23 defaults that reshape the editor are
  pinned back for every builder host through new exports of `@endora-commerce/page-builder-core/editor`:
  `withPuckLegacySideBar(plugins)` keeps the stacked Components + Outline side bar instead of the
  0.21 Plugin Rail, `PUCK_LEGACY_VIEWPORTS` keeps the 0.20 Small / Medium / Large viewports without
  the 0.21 full-width one (the CMS host keeps passing its own breakpoints), and `PUCK_LEGACY_DND`
  keeps the 0.20 fluid drag-and-drop instead of the 0.23 insertion line. A host of your own built on
  these packages can pass the same three to its `<Puck>`.

  `@puckeditor/core` 0.23 requires Node 20 or later, below this platform's own floor (22.17).

### Patch Changes

- 5faaa66: A scaffold of release X now names every package of release X at exactly X.

  `endora install`, `endora new instance` and `endora new storefront` — and so
  `npx create-endora-commerce@X` — used to write `^X` for the platform, every module, the admin
  shell, the design system, the page-builder and component packages and the CLI, and `X` exactly
  only for `@endora-commerce/contracts`. Run after a newer patch was published, the install
  resolved the carets to the newer patch and kept `contracts` at X: two copies of `contracts` and
  one unmet-peer warning per module, in a tree nobody had edited. Every package of the release is
  now written exactly, in the root, `admin/` and `docs/` manifests and in the storefront, so a
  scaffold of X installs X on any day and moves forward only through `pnpm run upgrade`, which
  keeps an exact pin exact. A package of the scope at another version than the release keeps its
  caret, and third-party ranges are unchanged.

  An instance already scaffolded with carets needs nothing: `pnpm run upgrade` (or, on `0.101.x`
  or earlier, `pnpm add -D -w @endora-commerce/cli@<version>` then `pnpm exec endora upgrade
<version>`) puts it on one version.

- @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- @endora-commerce/contracts@0.101.1

## 0.101.0

### Minor Changes

- 5749604: Endora Commerce can be served from **one host with paths** — the storefront at `/`, the admin under `/admin`, the API under `/api` — as well as from one address per component.

  `@endora-commerce/cli`
  - **`endora install --public-url <origin>`** selects that layout. It stands for `--api-url <origin>`, `--storefront-url <origin>` and `--admin-url <origin>/admin`, each applied where the run has a use for it (so it works with `--only` on each machine in turn), and is refused beside any of the three. The API's address in this layout is the host itself — its routes already begin with `/api/v1` — so `--api-url` and `--storefront-url` still refuse a path, and now say why.
  - **`--admin-url` accepts a base path** after its origin (`https://example.com/admin`, or any other plain path; no trailing slash, query or fragment) and is accepted by a run that stands the admin up without the API, where it used to be refused. The path is written as `ADMIN_BASE_PATH=<path>/` into `admin/.env`.
  - **The scaffolded `admin/vite.config.ts` reads `ADMIN_BASE_PATH` as Vite's `base`** (default `/`). An instance scaffolded before this release gets the same by adding `base: env['ADMIN_BASE_PATH'] || '/'` to its own configuration.
  - With the API in the run, `ADMIN_BASE_URL` is the admin's whole address, path included, and `CORS_ALLOWED_ORIGINS` holds origins, each once. A port in an origin two components share is the proxy's, and is no longer written as either component's `PORT`.
  - The wizard, for a run that stands up only some components, asks how the three are reached before it asks any address: _one address each_, or _one address, with paths_ — which is then one question.
  - The closing block of such a run lists the routing the host owes: `/api/` and `/assets/file/` to the API unchanged, `/api/revalidate` exactly to the storefront, `/admin/` to the admin with its `index.html` as the fallback, everything else to the storefront.
  - **`deploy/nginx.paths.example.conf`** (single-host topology) is that routing for nginx, and `deploy/README.md` gains a section on it. `Dockerfile.admin` says how the image is built for a base path: a committed `admin/.env.production` holding `ADMIN_BASE_PATH=/admin/`.
  - **Both nginx examples forward `$http_host`** — the host with its port — as `Host` and `X-Forwarded-Host`, where they forwarded `$host`. Behind a proxy on any port but 80 or 443 the storefront refused every form submission (`x-forwarded-host … does not match origin`), because Next compares the two.
  - The storefront this CLI carries: its service worker leaves requests under `/admin` to the network, as it leaves `/api/`.

  `@endora-commerce/admin-shell`
  - **`AdminRoot` mounts its router under the bundle's base path.** New optional prop `basename`; by default it is derived from Vite's `import.meta.env.BASE_URL`, so a project built with `base: '/admin/'` gets a router under `/admin` with nothing else to set. With the default base nothing changes. New export `routerBasename(base)`.

  `@endora-commerce/mod-blog`, `@endora-commerce/mod-catalog`
  - Two admin screens linked with a raw absolute `href` (the _new category_ button of the blog category tree; the product links in the bulk-edit result list). Under a base path a raw `href` leaves the admin, and at the root it reloaded the application; both are the router's `Link` now.

- 0ad1d67: `endora install` — and so `npx create-endora-commerce` — can stand the API, the Admin UI and the storefront up **each on a machine of its own**.
  - **`--only <api|admin|storefront>[,...]`** (repeatable) names the components this run stands up on this machine. Absent, all three, and the run plans the steps it planned before. It is a third axis and replaces neither `--without <member>` (what the tree holds) nor `--topology` (which example deployment files are written): a selection without `admin` behaves as `--without admin`, one without `storefront` as `--no-storefront`, and naming the two spellings in contradiction (`--only admin --without admin`) is refused.
  - **`--only api`** writes the instance without its admin member and runs today's pipeline. **`--only admin`** writes the same instance tree — backend member included, because the admin's screens are derived from the module packages that tree installs — and runs `pnpm install` and `pnpm run build:admin`: no database, no service, no migration, no administrator. **`--only storefront`** writes no instance; `<dir>` is the storefront's own directory and the one step is its `pnpm install`.
  - **`--api-url`, `--admin-url`, `--storefront-url`** are public origins (scheme, host, optional port — a path or a trailing slash is refused) and **`--sales-channel <code>`** a Sales Channel code. Without `api`, `--api-url` is required and is written as `VITE_API_BASE_URL` in `admin/.env` and as `NEXT_PUBLIC_API_BASE_URL` / `BACKEND_BASE_URL` in the storefront's `.env`; a storefront without `api` also requires `--storefront-url` and `--revalidate-secret`. With `api`, each origin given is written into the instance's `.env` — `PUBLIC_API_BASE_URL`, `ADMIN_BASE_URL` (where the instance declares it), `STOREFRONT_BASE_URL` and `CORS_ALLOWED_ORIGINS`. A line you already answered in `.env` is never written over.
  - **`REVALIDATE_SECRET`**: a run with `api` and no storefront generates it once (or writes `--revalidate-secret` verbatim) into the instance's `.env`, names the file and never prints the value. A run without `api` never generates it.
  - **A flag that answers a question the selection removed is refused**, in the same single refusal as everything else: `--demo`, `--no-demo`, the four `--admin-*` administrator flags, `--no-services` and `--admin-url` without `api`; `--without`, `--module`, `--deployment`, `--topology` and `--storefront-dir` when no instance is written; `--sales-channel` with `api`.
  - **The wizard's** parts question now reads _"Which parts should this machine run?"_ and lists `api`, `admin`, `storefront`, then `docs`. Enter on the untouched list is unchanged. A strict subset is asked where the other machines are; a required origin re-asks on an empty line or a value that is not an origin, and the secret is read without echo. The `[answers]` line's `total` is the number of questions the selection has — still `7` for all three.
  - **The closing block** lists start commands for the selected components only and, for a strict subset, the four facts no single machine can check: the API's `CORS_ALLOWED_ORIGINS`, the API origin being bound at build time, the same-site requirement of the `SameSite=Lax` session cookies, and the module set an admin's tree must share with the API. `deploy/README.md` states the same four under `--topology three-host`. `--without backend` is still refused; its sentence now names `endora install <dir> --only admin --api-url <origin>`.

  Fixed along the way, in every selection:
  - **The admin's and the storefront's ports are no longer constants.** A taken `3002` or `3000` is replaced by a free port, written as `PORT` into `admin/.env` or the storefront's `.env`, said out loud, and — with the API in the run — added to the instance's `CORS_ALLOWED_ORIGINS`, `ADMIN_BASE_URL` and `STOREFRONT_BASE_URL`; `NEXT_PUBLIC_SITE_URL` names the same port. A loopback `--admin-url` / `--storefront-url` with a port (`http://localhost:4000`) is the port that component is served on. The closing block prints the addresses.
  - **An API on a port of its own is what the admin bundle is built against**: `PORT` in the target's `.env` is written as `VITE_API_BASE_URL=http://localhost:<port>` into `admin/.env`. The bundle used to be built for `localhost:3001` regardless.
  - **`--registry` reaches the storefront.** It was passed to the instance only, so the storefront beside it was written with no `.npmrc`.
  - **`--revalidate-secret` is written into the instance as well as the storefront**, and the shared secret now reaches an instance whose `.env` you placed before the run. It was written only over a commented placeholder, and a placed `.env` has none — so pinning `PORT` first left the pair with one half.
  - **The printed `dev:all` command for a storefront in a non-default directory runs.** It was printed as `pnpm run dev:all -- --storefront-dir <path>`; pnpm passes the `--` on and `endora dev` refused it. It is now `pnpm run dev:all --storefront-dir <path>`.
  - **The storefront this CLI carries starts under pnpm.** Its `dev` script handed `node` the path of a pnpm shell shim and exited at once, which stopped every `pnpm run dev:all` that had a storefront beside the instance. `dev` and `start` now run Next's own entry through `node --env-file-if-exists=.env`, so `PORT` in the storefront's `.env` is the port both listen on.

- d919418: `npx create-endora-commerce <dir>` (`endora install`) and `endora new storefront <dir>` now write the storefront **outside a checkout of the platform repository**. The CLI's build runs the same `planStorefront` over the reference storefront and ships the finished plan in `dist/storefront-reference/`; where no checkout is above the working directory the commands write that. Inside a checkout nothing changes: the storefront is still copied from the checkout.

  What a consumer sees:
  - `--no-storefront` is no longer needed anywhere. `endora install <dir>` writes `<dir>-storefront` beside the instance and installs it; the wizard's parts checklist shows the storefront as a toggleable, pre-checked row.
  - The packaged reference leaves out the reference storefront's Playwright screenshot baselines (8.4 MB of the 10.8 MB tree) and reports that as an omission, with `pnpm exec playwright test --update-snapshots` as the way to record your own. A checkout's scaffold still copies them.
  - `--registry <url>` is applied at run time to the packaged plan, through the same code a checkout's plan goes through.
  - `pnpm pack` / `pnpm publish` of this package refuses a `dist` with no packaged reference (`prepack`). A build made without git or without the storefront tree — a container image — still succeeds and writes none.

  `endora install` also changed in four ways:
  - **Ports.** Before anything is written, it probes the host ports the development stack publishes. A default that is taken is moved to a free one (`POSTGRES_PORT=15432`, …), written into the instance's `.env`, and the derived `DATABASE_URL` / `REDIS_URL` / `MEILISEARCH_URL` / `SMTP_URL` follow it — they used to be composed from the defaults regardless, so the run died at `dev:services` or, worse, pointed at another project's Redis. A `*_PORT` you set in the target's `.env` is never moved: taken, it is a refusal with nothing written. Addresses are now derived when the target already held a `.env`, too.
  - **The administrator's password is not printed.** The `[n/N]` echo, `--dry-run` and the resumable list show `--password=<password>`, and the step no longer passes the password as an argument at all: it runs `admin:create -- … --password-stdin` and writes the password to the command's standard input (`InstallStep.stdin`). As an argument it was echoed twice by pnpm and once by the operator CLI's own log.
  - **The resumable list starts at the step that failed** (it started after it), and each line names its directory.
  - **The closing block** names the API on the instance's own `PORT` rather than `3001`, says when that port is in use, and under `--no-services` no longer promises a mail catcher. The storefront's `NEXT_PUBLIC_API_BASE_URL` and `BACKEND_BASE_URL` use the same `PORT`.

  API: `NewStorefrontResult.reference` is `StorefrontReference | null` (null when the packaged reference was written) and gains `source`; `NewStorefrontOptions` / `InstallOptions` gain `packagedReferenceDir`; `InstallOptions` gains `portInUse`; `runNewStorefront` and `storefrontDeclaredInputs` no longer throw outside a checkout when the CLI carries a reference. New exports: `resolveStorefrontSource`, `StorefrontSource`, `NoReferenceStorefrontError`, `readPackagedReference`, `ownPackagedReferenceDir`, `PackagedReference`.

  `@endora-commerce/mod-admin-users`: `admin_users create` accepts `--password-stdin` in place of `--password=<p>` and reads the password from standard input. Both at once is refused; `--password=` works as before.

  `@endora-commerce/platform`: the operator CLI no longer logs a credential. The reason it opens a command's system scope with (`tenant.escape_hatch`, `cli: <argv>`) was the raw argv, so `admin_users create --password=…` wrote the password into the log; the value of any `--flag=value` whose name contains `password`, `passphrase`, `secret`, `token`, `credential` or `api-key` is now `<redacted>`.

### Patch Changes

- 40ce6f4: `ASSETS_LIBRARY_HMAC_KEY` no longer accepts a placeholder as a signing key. A value beginning `change-me` — what the env examples carried — is not hex, so `HmacSigner.fromEnv` read it as raw bytes and signed private asset links with a string every copy of the example shares. It now throws, naming the key and `openssl rand -hex 32`, exactly where an unset key already did. The `deploy/` examples `endora new instance` writes leave the key empty, with the sentence saying what empty costs. A deployment still running on a copied placeholder will have its private asset links refused until a real key is set.
- The `deploy/Dockerfile.backend` that `endora new instance` writes now defaults its `DEPLOYMENT` build argument to the instance's own deployment (`ARG DEPLOYMENT=<the directory under apps/>`). A blank `DEPLOYMENT` is bare core, so an image built without `--build-arg DEPLOYMENT=…` composed none of the overlay modules its own tree carries, and nothing said so. Passing the argument still overrides it, and an empty value still builds bare core. An instance written earlier keeps its old Dockerfile: add the default to its `ARG DEPLOYMENT` line by hand.
- 40ce6f4: `endora generate` in an instance now exits 1 in two cases where it exited 0. A `migrations/` or `entities/` directory, or a source declaring an `@Entity()` class, under `apps/<deployment>/modules/` is refused before anything is written, naming each file: an overlay module contributes no schema, and nothing in an instance would have run it. And a finding in the divergence report — a divergence with no sentence in `divergence.ts`, a sentence for one that is gone, a declaration field not written as a literal — now fails the command after the report is written, with what each kind asks for; it used to print the finding and succeed, so `pnpm run setup` passed over an unexplained divergence. A script that runs `pnpm run generate` over a deployment with open findings will now stop there.
- 40ce6f4: An instance written by `endora new instance` (and so by `npx create-endora-commerce`) now composes its own overlay directory with no hand edit. It wrote `apps/<deployment>/` and no `DEPLOYMENT`, so an overlay module placed there was silently not composed; and it did not declare `@endora-commerce/contracts`, so any overlay `manifest.ts` stopped every command with `ERR_MODULE_NOT_FOUND`. The run now writes `DEPLOYMENT=<deployment>` into `.env` and `.env.example`, and declares `@endora-commerce/contracts` in the root `dependencies` at the exact version the resolved platform pins. With no `--deployment`, a `DEPLOYMENT` in a `.env` you placed in the target directory first names the directory. An instance created by an earlier release needs both lines added by hand: `echo "DEPLOYMENT=<dir under apps/>" >> .env` and `pnpm add -w @endora-commerce/contracts@<the platform's version>`.
- 40ce6f4: `endora new module <id> --name … --description …` now works inside an instance. It used to stop there, naming `backend/scripts/generate-module-manifests.ts` as missing. Inside an instance it writes an overlay module — `apps/<deployment>/modules/<id>/` with `manifest.ts`, `backend.ts` and both `i18n/` bundles — which the instance composes with no build; `--depends`, `--permission`, `--activation-setting`, `--non-deactivatable` and `--dry-run` apply. The flags that ask for what an overlay module cannot be (`--entities`, `--tenant-scope`, `--admin`, `--action`, `--ports`, `--worker`, `--subscriber`, `--dir`, `--scope`) are refused with exit 1 and the reason, before anything is written. Inside a checkout of the platform repository the command writes a module package exactly as before. `runNewModule`'s result gains `overlay: { deployment } | null`.
- 25b99b2: The two READMEs a reader meets on npmjs now say what the packages do. `create-endora-commerce`'s still said _Not yet published_ and that its command did not resolve; it now shows the two commands, what they write, and links the getting-started page. `@endora-commerce/cli`'s was the generated stub that described "scaffolding and conformance tooling" and nothing else; it now lists `endora install`, `new instance`, `new storefront`, `new module`, `generate`, `dev` and `check` with one line each, and is hand-written from here on — the manifest generator no longer rewrites it.
- be758bb: `endora install` now moves the API to a free port when 3001 is taken, as it already did for the development services, the admin and the storefront. It used to report the busy port in the closing block and leave everything pointed at it, so on a machine that already runs something on 3001 the printed `dev:all` could not start the API. The chosen port is written as `PORT` into the instance's `.env`, and everything that names it follows: `VITE_API_BASE_URL` in `admin/.env`, the storefront's `NEXT_PUBLIC_API_BASE_URL` and `BACKEND_BASE_URL`, `PUBLIC_API_BASE_URL` where the instance declares it, and the closing block. A `PORT` you set in the target's `.env` before the run is used as written and never moved; if it is busy the run still says so. A loopback `--api-url` (`http://localhost:4000`) now also names the port the API listens on, as `--admin-url` and `--storefront-url` already did for their layers.
- be758bb: `endora install` no longer lets two instances share one development stack. Compose names a project after its directory, so a second instance called `shop` — under another parent, or written again after the first was deleted — adopted the first one's containers and mounted its volumes without a word. Before anything is written the run now asks Docker whether a project of the directory's name already has containers or volumes on this machine. If it does, the stack gets a name of its own (`<dir>-<six hex of the path>`), written as `COMPOSE_PROJECT_NAME` into the instance's `.env` and said in the output; `pnpm run dev:services` and `dev:services:down` follow it unchanged, because Compose reads that file. A `COMPOSE_PROJECT_NAME` you set yourself is never replaced: if it is taken the run refuses, naming what holds it.
- be758bb: The temporary host `endora install` provisions is now installed with `--ignore-scripts`. It is read and deleted, so nothing in it needs building, and under pnpm 10 the step used to end with an _Ignored build scripts … run pnpm approve-builds_ box about a directory the operator never sees again. The step's description now says what it counts: the `@endora-commerce/*` packages of the release, which is one fewer than the release publishes because the unscoped `create-endora-commerce` is not installed there.
- 5518597: Four things `endora install` and the trees it writes said that were not true. A `--dry-run` on a machine with a taken port named the mail catcher on the document's default port a few lines after saying it would be published on another; the closing block now uses the ports the run planned. The scaffolded instance README told every reader to run `endora new storefront` next, although `endora install` had already written one beside it, named `generate` as the only command that refuses overlay schema (`migrate`, every `module:*` command and the API at boot refuse it too), and called `module:enable` the operator's switch; it now says where the storefront is and when to write one, lists every refusal, describes the Modules screen, and says where a moved port is written down. `endora new module`'s `--entities` refusal carries the same correction. And a scaffolded storefront now has a `README.md`: what it is, which of its `.env` values are fixed at build time, how `dev`, `build` and `start` run, and where theming is documented.
- be758bb: Three things the install wizard said before it could know them. Its first line stated a total — `0 of 7 answers came from flags` — before the parts were chosen, above a run whose `[answers]` line then said `total=3`; the total is now printed only when the flags already fixed the selection. The directory question said _instance_ even when the next answer made the directory the storefront's own; with the parts still to be chosen it now asks `Which directory should it be written to?`. And the parts checklist kept `[x] docs` beside a storefront-only selection; a member row is now shown unchecked, with the reason, once neither the API nor the admin is selected. A script that matches the wizard's prompts by text needs the new wording.
- be758bb: An overlay module that ships schema is now refused by `migrate` as well, and every entry point prints the refusal as a sentence. `migrate` composes nothing, so over a tree with a `migrations/` directory under `apps/<deployment>/modules/` it applied every package's schema, none of that directory's, and exited 0; the API and the worker refused it, as an uncaught exception with a stack trace. `@endora-commerce/platform/composition` now exports `refuseOverlaySchema(deploymentRoot)`, which prints the refusal and exits 1, and `exitOnRefusal`, for `.catch()` on `composeApp`: it prints an `OverlaySchemaError`'s message and exits 1, and rethrows anything else untouched. `endora new instance` writes both into `backend/src/migrate.ts`, `index.ts` and `worker.ts`, and the operator CLI (`runCli`) prints the same refusal without a stack. An instance written by an earlier release gets the clean message and the `migrate` check by adding those three lines by hand; without them it behaves as before.
- be758bb: A storefront written by `endora new storefront` or `endora install` no longer reports an unmet `eslint` peer on its first install. `eslint-plugin-jsx-a11y`'s newest release still declares a peer that stops at eslint 9, while the storefront — like the platform repository it is copied from — lints with eslint 10. The repository now states that combination at its root (`pnpm.peerDependencyRules.allowedVersions`), and the scaffold carries the root's rules into the storefront's own manifest, because pnpm reads them from a root manifest and the scaffolded storefront is one.
- be758bb: `endora new storefront`'s plan no longer reports a rewrite inside a file it omits. `test/tailwind-module-package-sources.test.ts` had one reference retargeted and was then left out for another, so the same report listed it under both `rewrites` and `omitted`. `plan.rewrites` now names only files that are written.
- be758bb: A scaffolded storefront's `pnpm run start` now serves the build `pnpm run build` produced, without the warning. The storefront builds with `output: 'standalone'`, and its `start` script ran `next start`, which prints `"next start" does not work with "output: standalone" configuration`. `start` is now `node --env-file-if-exists=.env scripts/start-standalone.mjs`: it finds the standalone server under the directory's own name, puts `.next/static` and `public/` beside it on every start, and listens on every interface on the `PORT` in `.env`. If the tree was not built it says to run `pnpm run build`. `dev` and `dev:all` are unchanged — they run `next dev`. A storefront written by an earlier release keeps its old script; copy `scripts/start-standalone.mjs` and the `start` line from a new one to get this.
- @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- fac27a4: `endora generate` now imports the Tailwind sources of every installed package that ships admin UI, not only the ones declared at the instance root. In a scaffolded instance the admin member declares `@endora-commerce/admin-shell` and `@endora-commerce/admin-kit`, and pnpm links them into `admin/node_modules`; the generator looked only in the root `node_modules`, skipped the shell without a word, and its utility classes were never compiled — the sign-in card rendered at the top-left of the page instead of centred. Each declared dependency is now resolved from the directory of the manifest that declares it, and the population is closed over the dependencies and peers of every package that itself declares `./tailwind.css`, so a UI package another one renders (`@endora-commerce/page-builder-core`, `@endora-commerce/email-components`, installed by pnpm as peers and declared by nobody) is scanned too. A package the admin project cannot resolve by name is imported by a path relative to `admin/src/tailwind.generated.css`, which `endora generate` rewrites on every `dev` and `build`. Run `pnpm run generate` (or rebuild the admin) after upgrading.
- 99cbbcc: `endora install` on a machine without `pnpm` on `PATH` now prints commands that run as printed. It used to tell you to install pnpm globally first and then print `pnpm run dev:all`, which fails with "command not found" when that line is skipped — as the public acceptance run against `0.100.1` showed. Every command it hands over (`dev:all`, `start`, `preview:admin`, the storefront's build and start, the demo seed/reset hint, `dev:services:down`, and the remaining steps after a failure) now runs this release's pinned pnpm through `npx --yes pnpm@<version>`, which needs only Node and npm and puts that pnpm on `PATH` for the instance's own nested scripts. With `pnpm` on `PATH` the commands stay `pnpm …`.
- 54c7417: `demo seed` on an instance scaffolded by the CLI now builds a working demo shop. Before, it created every module's own demo rows and nothing that joins them: `admin@demo.local` and both sales representatives had no admin role (`/admin/me` answered `permissions: []`, so the admin sidebar was empty), and the 203 demo products were sold on no sales channel, so the storefront listed none. The wiring — roles, channel and category bindings, the menu, prices, stock, the demo buyer, attributes, images, attachments and the credit limit — was a file in the platform repository's own host, which no instance had.

  It is now the new package `@endora-commerce/demo-composition`. The platform's operator CLI finds an installed package declaring `"endora": { "type": "demo-composition" }` when the instance's `cli.ts` passes no `demoComposition` loader, and runs it; with none installed, `demo seed` behaves as before and its notice now names the package to add. `endora install --demo` and the new `endora new instance --demo` add the package to the instance's module list and write no file into the tree.

  The demo adopts the instance's system-default sales channel as its retail channel and keeps that channel's code when the operator chose one (`DEFAULT_SALES_CHANNEL_CODE`); only the platform's fallback code, `default`, is renamed `pl_retail`, as before. It used to rename any code, which would have moved the demo off the channel a storefront is built against.

  `@endora-commerce/platform/demo` — the host-internal subpath no module may name — no longer exports `NO_DEMO_COMPOSITION_NOTICE` or the `DemoCompositionLookup` type; their only consumer outside the platform was the loader this change removes. `DemoCompositionInput` stays, as the argument `createDemoComposition` takes.

  To fix an existing instance: `pnpm add -w @endora-commerce/demo-composition` at the instance root (it is a pnpm workspace, so plain `pnpm add` refuses), then `pnpm run cli demo seed` again. The seed is idempotent, so the rows already there are joined rather than duplicated.

- @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- f988e26: `endora install` on a machine without `pnpm` on `PATH` now runs the pnpm this release pins, instead of `corepack pnpm@latest`. The `latest` tag had moved to a pnpm (12.8.1) whose `bin/pnpm.mjs` the corepack bundled with Node 22.18 cannot start, so the install died with `Cannot find module '…/pnpm/12.8.1/bin/pnpm.cjs'` before installing anything. The CLI's build now records the repository's own `packageManager` (`pnpm@9.15.0`) in its release index, `endora install` runs exactly that through corepack, and the instance it scaffolds declares the same `packageManager`, so the CLI and the instance agree on one pnpm.

  With that pnpm reached through corepack, the instance's own scripts — `setup` chains `pnpm run generate && pnpm run build && …` — still found no `pnpm` and failed with `sh: 1: pnpm: not found`. The pipeline's steps now run with a `pnpm` shim for the pinned version first on their `PATH`, in a temporary directory the run removes on exit (never `corepack enable`), and the closing block tells you to put that pnpm on your own `PATH` before the commands it prints.

- @endora-commerce/contracts@0.100.1

## 0.15.0

### Minor Changes

- c9faba1: Add `endora dev`, and a `dev:all` root script in every instance `endora new instance` and `endora install` write. From the instance root, `pnpm run dev:all` starts the API (`pnpm run start`), the admin preview (`pnpm run preview:admin`, when the instance has an admin) and the storefront beside the instance (its `pnpm run dev`, when there is one at `<dir>-storefront` or at `--storefront-dir <path>`), in one terminal with each line prefixed by its layer. Ctrl-C stops all of them and exits 0; any one layer ending stops the others, names which, and exits with that layer's code. `--no-storefront` starts the API and the admin preview only.

  No per-layer script changes: `build`, `build:backend`, `build:admin`, `start` and `preview:admin` keep their values, and each layer is still built and deployed on its own. The instance README lists the new script, and the closing block `endora install` prints now names `pnpm run dev:all` first, followed by the per-layer commands it replaces for everyday use.

  An instance scaffolded by an earlier version gains the script by adding `"dev:all": "endora dev"` to its root `package.json`; the `@endora-commerce/cli` devDependency it already declares provides the binary.

- 797a579: `endora install` now works from an empty directory, including through `npx create-endora-commerce`. When `@endora-commerce/platform` is not installed beside the target or the working directory, it first installs every package of this CLI's release into a temporary directory under the OS temp directory, reads the module set from there, and removes it once the instance is written; if that install fails the directory is kept and its path printed, and the command exits with the install's own code. `--dry-run` provisions and removes it too. The release is read from `dist/release-index.json`, which the CLI's build now writes. When the platform already resolves, nothing changes.

  With no `--module`, `endora install` now installs every module package it resolved that is not separately licensed (`SEE LICENSE IN` / `UNLICENSED`), closed over dependencies as before, instead of only the modules the platform cannot run without; its closing block names the count and that any module can be switched off in the admin under Modules. If one of those modules depends on a separately licensed one, the run is refused (F2) rather than installing it. `--module` and `endora new instance`'s default are unchanged. `resolveModuleSet` gains an optional third argument, `{ seed: 'required' | 'available' }`, and `runNewInstance` a `moduleSeed` option; `ModuleCandidate` gains `license`.

- 224fe10: `endora install` asks, at a terminal, what its flags did not answer: the directory (recommending `./endora-commerce`), which parts to write (a checklist over the instance's members and the storefront), whether to start the development services, whether to seed demo data (no default: Enter asks again), and the administrator's e-mail, password (not echoed) and name. Every question has a flag, and with `--non-interactive`, `--dry-run`, a CI marker or no terminal on either descriptor it asks nothing — a missing answer, the directory now included, is one refusal naming every flag still owed. Each run prints an `[answers]` line (`flags=`, `prompted=`, `recommended=`, `defaulted=0`) and the closing block names every recommendation taken with what reverses it.

  `endora new instance` and `endora install` accept `--without <member>` (repeatable; `admin` or `docs`), which writes the instance without that member while keeping the same module list. `--without backend` and a name that is not a member (including `storefront`, which `--no-storefront` leaves out of `install`) are refused before anything is written. The vocabulary is exported as `MEMBER_VOCABULARY` beside `memberRefusal`.

### Patch Changes

- 82986ff: The example deployment files `endora new instance` writes now migrate and install. The `backend-migrate` one-shot ran `node dist/db/migrate.js up`, a file the scaffolded backend never emits, so it exited non-zero and the API waiting on it never started; it now runs `node dist/migrate.js`, the file `backend/src/migrate.ts` compiles to. A new `backend-install` one-shot runs `node dist/module-commands/install.js --all` (the compiled `module:install --all`, idempotent) after the migrations and before the API, in `deploy/compose.prod.yml` and in the three-host `deploy/three-host/compose.backend.yml`, so a fresh database runs every module's install hooks. An instance scaffolded by an earlier version can copy the two service blocks from a newly rendered example.
- fe176a6: `endora new storefront` now writes a `Dockerfile` that builds in the storefront it scaffolds. It used to copy the reference storefront's own `Dockerfile`, which builds from the platform repository's root and stops at `scripts/collect-workspace-manifests.sh`, a file a scaffolded storefront does not have. The rendered one installs from the storefront's `package.json` and committed `pnpm-lock.yaml`, runs `pnpm run build`, and serves the standalone output; its build arguments are the storefront's entries in the instance build-input declaration. With `--registry` it also copies `.npmrc` and reads the registry token from a BuildKit secret (`--secret id=endora_npm_token,env=ENDORA_NPM_TOKEN`), never from a build argument. A `.dockerignore` is written beside it, so `.env` and the installed trees stay out of the image. A storefront scaffolded by an earlier version can take both files from a new scaffold.
- 4b1844c: Reword two source comments that ship in `dist`: the `TOKEN_VARIABLE` note in
  `new-storefront/npmrc` now speaks of an operator, and the port-catches rule note
  in `check/estate` describes the packages it measures by what they are
  (integration-heavy, with ports owned elsewhere). No behaviour change.

## 0.14.0

### Minor Changes

- 4d8a3b6: The generated module reference page's licence row now states what the module's package is
  published under — its `package.json` `license` — instead of the manifest's `license` field, an
  edition-tier enum no module sets, which rendered `—` on every page. The row is renamed from
  `Licence tier` to `Licence`; an SPDX licence renders as declared (`` `MIT` ``), and a
  `SEE LICENSE IN <file>` licence renders as declared with a note that the terms ship in that file.
  A module no package ships (`core`) still renders `—`.

  New export: `publishedLicenseOf(manifestPath, shipsFrom)` from
  `@endora-commerce/cli/lib/docs-artefacts.js` reads the licence from the nearest `package.json`
  above a manifest, and answers `null` unless that file's `name` is the shipping package.
  `referenceOf(moduleId, loaded, shipsFrom, prosePage, publishedLicense?)` takes the licence as a
  new optional fifth argument; without it the row renders `—`.

  An instance running `endora generate` sees every reference page's licence row change once.

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0

## 0.13.1

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0

## 0.13.0

### Minor Changes

- 9b7a884: Generated documentation pages emit their YAML front matter before the do-not-edit banner.

  `emitModuleReference` and `emitModuleMap` (`lib/docs-artefacts.js`, and therefore
  `renderModuleReferencesFrom`, `renderModuleMapFrom` and `endora generate`'s documentation
  artefacts) used to write the `<!-- AUTO-GENERATED … -->` comment first and open the `---` fence
  underneath it. Front matter is front matter only at byte 0, so Docusaurus never parsed that
  block: `title`, `sidebar_label` and `description` were inert on every generated page, and
  because the banner was then also the page's first content node — an HTML comment rather than a
  `# ` heading — the `contentTitle` fallback was closed too. Every module reference page and the
  module map shipped titled with its own doc id (`catalog | Your Site`) instead of the title it
  declared, in the site navigation, the browser tab, the `<title>` element and the social preview.

  A front-matter value that YAML would misread is now double-quoted. The reference page's
  `description` is the sentence _"Everything the `<id>` module's manifest declares: permissions,
  …"_, and `: ` inside a plain scalar is an incomplete mapping pair — so the moment the block above
  became parseable, `docusaurus build` failed in `gray-matter` on the first generated page it read.
  Quoting is on demand: a value that needs none is still emitted plain, so `title` and
  `sidebar_label` are unchanged.

  The banner is unchanged and still emitted, one blank line below the closing fence, where it is
  still a plain "do not edit" instruction to anyone reading the source and is invisible in the
  rendered page. The `header` parameter of both functions keeps its meaning, so a host passing its
  own banner string needs no change.

  **Regenerate and commit the rewritten pages** — `pnpm --filter backend run composer:generate` in
  this repository, `endora generate` in an instance. The bytes of every generated page change, so a
  tree that does not regenerate will fail `overlay:check` (or its instance equivalent) on the
  drift. If you keep translated copies of these pages, their front matter has to move too, and any
  hash you have pinned against the English body changes with it: the body now begins with the
  banner.

### Patch Changes

- 86f6a5e: `endora new` declares `@docusaurus/core` and `@docusaurus/preset-classic` at `^3.10.2`, the version the documentation site now builds with, instead of `^3.10.0`.
- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- c45614b: The `port-catches` rule no longer reads one module's catches through another module's sources. A call's arguments bind a callee's parameters only when the call site's file declares the callee or imports it through a relative specifier (followed through relative re-exports), instead of whichever declaration of that name the walk read last; and the gates an alias carries are those of the alias scopes visible where the site reads it, instead of every alias of the same spelling. A module's classification therefore no longer changes when another module's sources are added to or removed from the population. Sites that existed only through a same-named declaration in another module disappear from `findPortCatches`.
- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0

## 0.12.1

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0

## 0.12.0

### Minor Changes

- 56ac8af: `endora generate` renders a host's test entity index, and `./lib` publishes the renderer

  A server-bound test needs the entity class **the ORM registered**, and a module package publishes
  one `entities` array and no entity class by name (D-168). _Which_ modules a host installed is the
  one fact `@endora-commerce/test-kit` may not know (feature 109 R2.2, FR-001), so the index is a
  generated per-host artefact: `backend/test/entities.generated.ts`, every installed module keyed by
  its own `endora.id`, with the `entities` array off its published `./backend`.

  `./lib/entity-index-artefact.js` is the renderer, one derivation over two populations
  (`instance-repository.md` R3.5) exactly as `./lib/admin-artefacts.js` is: `endora generate` runs it
  over an instance's installed packages and `composer:generate` runs it over this repository's
  workspace members. A module package publishing no `./backend` is refused rather than skipped — a
  skip reports an installed module as one nobody installed, which sends its operator to look at
  their install rather than at the artefact.

  It is the fifth artefact family and the first that belongs to **no member**, which narrows two
  things rather than weakening them. The `generate` script and the `@endora-commerce/cli`
  devDependency are now written for a headless instance that installed a module, because such an
  instance does have something to render. And `endora generate`'s exit-1 refusal — _a run that wrote
  nothing and said it succeeded_ — now fires on a workspace with no member, no deployment **and no
  installed module**, and its message names the third condition.

- ca34f24: `endora check` gains package-scope hosts for two rules that until now had none, and publishes
  their analyses on two new `./rules/*` subpaths.
  - **`check-entity-tenant-classification`** — every persisted entity class carries exactly one
    tenant-scope decorator (`@OrgScoped`, `@CustomerScoped`, `@GlobalEntity`,
    `@TransitivelyScoped`, `@RuleScoped`). It reads the **emitted** artefact, because that is what
    the platform loads: `@Entity(` does not survive compilation, and the class-level
    `__decorate([Entity({…}), OrgScoped()], C)` call does. A package that was never built, or whose
    source is newer than its `dist`, is reported `unreadable` with the build command — never
    answered from source. `@endora-commerce/cli/rules/entity-tenant-classification.js` exports
    `analyzeSource`, `analyzeEmitted`, `analyzeEmittedFiles`, `classifyFindings`,
    `declaredEntityClasses`, `packageEntityFindings`, `walk`, `walkEmitted` and `remedyFor`.
  - **`check:entry-presence`** — a timer, a process-lifecycle handler or a `ctx.onBoot` hook that
    nothing can catch a throw from must decide the module's presence before it works. The rule is
    unconditional; a `nonDeactivatable` manifest exempts the boot hooks and not the timers.
    `@endora-commerce/cli/rules/entry-presence.js` exports `checkEntryPresence`,
    `findUngatedEntries`, `collectPresenceFiles`, `keyOf`, `remedyFor`, `bootHookDoesWork`,
    `bootHookContributes`, `EXPLANATION` and the finding types.

  `checkEntryPresence(input, ledger)`'s second argument is **required**: a host states which
  exemptions it is judging against rather than inheriting whichever ledger the library carried.
  - **`check:port-catches`** — a `catch` around a gated-port call may not swallow
    `ModuleDisabledError`. `@endora-commerce/cli/rules/port-catches.js` exports
    `checkPortCatches`, `findPortCatches`, `collectPortCatchFiles`, `keyOf`,
    `resolvedPortNames`, `lockedOwners` and the site types.
    `checkPortCatches(input, ledger)`'s second argument is now **required**, and
    `PortCatchInput` gains `peerOwners` — the gated port names the subject's peers
    provide. Without it the analysis admits nothing a _consuming_ package wrote:
    measured over this repository, 31 of the 41 packages with sites saw every one
    of them disappear when analysed alone.

  `@endora-commerce/cli/checks` additionally exports `readPeerOwners`,
  `NO_PEER_OWNERS` and the `PeerOwners` / `UnreadablePeer` types — what a package's
  installed and workspace peers own, read synchronously out of their emitted
  artefacts. It is the input Phase 3's owner-map rules share.

### Patch Changes

- 0515a1b: A module package may publish its own test support, on a new `./test-support` subpath

  Eleven vendor test doubles — the scripted Ergonode, UnoPim, Comarch XL, Infakt and wFirma
  clients, the three scripted media fetchers, the two webhook signers and the XL installation
  fixture — moved out of `backend/test/helpers/` into the packages whose protocols they encode.
  Each is now published at `<package>/test-support`, which is the first consumer-visible change:
  a specifier that was a relative path into an application's test tree is a bare one.

  The tables a module's tests need emptied travel the same way. `pim_pimcore`, `pim_ergonode` and
  `ksef` declare their own `volatileTables`, and `@endora-commerce/test-kit/support` gains
  `collectVolatileTables` to merge them — refusing two modules that claim one table, and any name
  that is not an unquoted identifier, because the collected set is interpolated into a
  `truncate … cascade`.

  `@endora-commerce/cli`'s command-coverage rule prunes the new layer from its walk. A fixture
  writer is not a service write, for the same reason a migration is not.

- Updated dependencies [b413e2d]
  - @endora-commerce/contracts@0.13.0

## 0.11.0

### Minor Changes

- 919afc0: `check:queue-names` — a BullMQ queue name may not contain `:`.

  **`@endora-commerce/cli`** adds `rules/queue-names.js`: the analysis behind the new
  `check:queue-names`, plus its `endora check` package-scope host and its estate entry. A site is
  `new <Binding>(<arg0>, …)` where the binding is what the file imported from `bullmq` (alias
  followed) and the class is one whose first constructor parameter is the queue name. `arg0`
  resolves as a literal, as a `const` in the same file, or as a `const` imported one hop over a
  relative specifier; anything else is an unresolved site, counted in the read line and never
  judged. One finding, `colon-in-queue-name`, and no ledger — a ledgered colon is a queue that
  cannot be constructed. The rule is the colon alone; the repository's broader
  `<module_id>.<verb>` convention is deliberately not enforced.

  **`@endora-commerce/mod-comarch-xl`** renames its three queues from `comarch_xl:detect`,
  `comarch_xl:sync` and `comarch_xl:shop-export` to the dot spelling every other module already
  uses. BullMQ owns `:` as its Redis key-namespace separator and refuses such a name in
  `new QueueBase` before it reaches Redis, so the module's worker start threw, its plugin never
  finished loading and the backend never listened — and the same throw landed in the activation
  control's gate-off phase, so an operator could not switch the module off either. No queue had
  ever been constructed under the old names, so no data migration is needed.

### Patch Changes

- aa12ebf: `endora check`'s estate manifest gains a row for `check:root-dispositions`, the
  rule that refuses a top-level repository entry carrying no recorded disposition.

  It is `repository-only`, and here that claim about the rule's _subject_ is
  unusually literal: a module package holds no root entry of its own — it
  contributes paths under `packages/` — and the question the rule asks has already
  been answered for anything a consumer installed from a registry. The row exists
  anyway because the manifest is not a curated subset: a rule that can never run
  for a package is printed with its reason rather than left absent, which is what
  stops `endora check` becoming a list somebody updates or does not.

- 8f61a6b: Every published package now ships its own `LICENSE` and `README.md`.

  npm force-includes a file named `LICENSE` into the tarball exactly as it does `README.md`,
  whatever `files` says, so the text has to be in the package directory and not only at the
  repository root — `LICENSE-COMMERCIAL.md` states that rule and, until this release, no package
  obeyed it. Measured on `master`: **0** of the 82 publishable packages carried a `LICENSE` and
  **14** carried a `README.md`, so every tarball shipped without licence text and 68 registry
  pages would have rendered empty.

  Both files are **generated**, by `pnpm --filter backend run manifests:generate`, and refused
  when stale by `manifests:check` in the `quality` job:
  - the `LICENSE` is the repository's root `LICENSE`, copied verbatim — the same single source
    the `license: MIT` field is already rendered from. A package that declares a licence of its
    own in the `SEE LICENSE IN <file>` form is skipped and keeps the file it names.
  - the `README.md` is rendered from what the package's own manifest declares: its description,
    its module id where it has one, every published subpath with what that layer holds, its peer
    dependencies with the optional ones marked, the locales its `i18n/` carries and what the
    tarball ships. A `README.md` **without** the generated marker on its first line is a human's
    and is never rewritten — the fourteen that existed are untouched.

  Five module packages also get their npm description back. `@endora-commerce/mod-blog`,
  `mod-credit-limits`, `mod-dhl-parcel`, `mod-google-analytics` and `mod-quote-requests` carried
  the note written when they were moved out of `backend/src/modules` — _"the first module to
  leave backend/src/modules … the manifest id stays identity of record"_ — as the sentence a
  registry shows under the package name. Each now carries the sentence its own module manifest
  declares, which is where `descriptionFor` seeds one from in the first place.

  No API changes, no new dependency, no behaviour change: what moves is what the tarball carries
  and what a package page says.

- Updated dependencies [4915024]
- Updated dependencies [8f61a6b]
- Updated dependencies [6b2ed26]
- Updated dependencies [55fc950]
  - @endora-commerce/contracts@0.12.0

## 0.10.0

### Minor Changes

- c7b3512: A scaffolded instance now carries a **runnable** development environment, and the operator CLI
  stops printing a command line that resolves to a different program.

  **`@endora-commerce/cli`** — `endora new instance` writes `compose.dev.yml` at the instance
  root: PostgreSQL, Redis, Meilisearch and Mailpit, started with
  `docker compose -f compose.dev.yml up -d --wait` in a tree whose `.env` has never been opened.
  Everything under `deploy/` pulls images the client has not built yet, so those three services
  were theirs to provision by hand. The new file is rendered from the **same** service catalogue
  the production examples are rendered from, so no second statement of what Endora needs to run
  enters a client's tree. Two new exports on `new-instance/deploy.js`: `developmentComposeFile`
  and `undefaultedExpansions`, plus `DEV_COMPOSE_PATH`.

  **`@endora-commerce/platform`** — `./cli` replaces the `CLI_USAGE` constant with
  `cliUsage(program?)` and `DEFAULT_CLI_PROGRAM`, and `dispatchCli`/`runCli` take a `program`
  option. The constant opened `usage: endora <module id> <command>`, and in a scaffolded instance
  `endora` on the path is the scaffolder — a different program, with no `demo` verb and no
  `<module id>` positional. The default is now `pnpm run cli`, which is what an instance's own
  next-steps block prints. `demoHelpFor(verb, program?)` takes the same parameter.

- 040617b: `endora install <dir>` — one command from nothing to an installed Endora Commerce.

  It composes `endora new instance` and `endora new storefront` and reimplements neither: it
  writes the instance, writes the storefront beside it as a sibling, derives the instance's
  `.env` from the `compose.dev.yml` the same run rendered, and then runs the sequence that block
  prints — `pnpm install`, `dev:services`, `setup`, `admin:create` and, when asked, `cli demo
seed`. Every step is echoed before it runs, a failing step exits with **its own** code and
  prints the remaining steps as a resumable list, and the seeding is the one step whose failure
  does not fail the install.

  **It never prompts**, and that is the whole reason this half could ship now: a command that
  asks nothing is under `cli-product.md` R2.5c's ceiling by construction, so the pipeline needed
  no amendment. The wizard is a later phase.

  Preconditions are decided completely before anything is written and reported in one refusal:
  the target directory, Node's version, a package-manager runner (`pnpm` on `PATH`, then
  `corepack pnpm@latest` — never `corepack enable`), a reachable Docker daemon unless
  `--no-services`, a reference storefront unless `--no-storefront`, all four administrator
  answers and the demo answer, which has deliberately no default.

  `REVALIDATE_SECRET` is generated **once** and written into both trees — the one value no
  sequence of the two existing commands can agree on.

- e647ea4: The root scripts that drive the development environment, and a next-steps block that is four
  lines shorter than the sequence it replaces.

  `endora new instance` now declares `dev:services` and `dev:services:down` (the `compose.dev.yml`
  this command writes, with `--wait` so `migrate` cannot race an initialising Postgres), the
  composite `setup` — `generate && build && migrate && module:install --all`, derived from those
  named root scripts rather than spelled out, so a change to one of them reaches it with nothing
  edited — and `preview:admin` with the admin member, which serves the bundle `build:admin`
  produced and which no root script and no printed step had ever named.

  `nextSteps()` takes a fifth argument, an options object carrying whether the admin member was
  written, the addresses read off the rendered `compose.dev.yml` and the mail catcher's URL. The
  block prints the services step first, names what `setup` runs so any step can still be taken by
  hand, and prints the development addresses rather than writing them — writing them into `.env`
  is FR-105 and waits on a ruling. `endora new storefront`'s block gains `pnpm run start`, which
  that manifest has declared all along and which was printed nowhere.

- d18aaaa: `endora new instance` closes its module set over `acknowledgedDependencies` as well as
  `dependencies`.

  The two spellings differ in one thing only — `acknowledgedDependencies` withdraws the install
  **ordering** a `dependencies` entry claims, for an edge whose ordering would close a cycle.
  `assertLockedModulesPresent` makes no such distinction: a module named in either array that the
  deployment does not ship raises `ReducedDeploymentError` out of `loadModulePresence`, before
  anything listens. So a scaffolded instance could be written with a set the platform then refused
  to boot, and was: `carts` names `promotions` through two ports, `promotions` was not in the
  derived set, and neither `pnpm run start` nor `pnpm run admin:create` got as far as a database.

  If you scaffolded an instance before this and it refuses to boot with `ReducedDeploymentError`,
  `pnpm add` the module the message names and run `pnpm run migrate && pnpm run module:install
--all`. A new instance needs nothing: the set it writes now contains it.

- 0eeb9b5: Require Node >= 22.18.0.

  The previous floor was 22.17.0, which MikroORM 7 sets. 22.18.0 is the first release that
  strips TypeScript types without a flag, and that is what loads a deployment's overlay module:
  in a scaffolded instance `apps/` is outside every compiled member, so the unit the platform
  `import()`s is the client's own `.ts`. On 22.17.x that import throws
  `ERR_UNKNOWN_FILE_EXTENSION` and the process dies before it listens. Emitting a `.js` beside
  the client's source was measured and refused — the overlay loader resolves `.js` before `.ts`
  while the divergence derivation admits both, so the sibling doubles every seam site in the
  report.

  Derived by probing 22.17.0, 22.17.1, 22.18.0 and 22.19.0 against a `.ts` module imported with
  no flag; 22.18.0 is the lowest that loads it.

  If you run 22.17.x, upgrade to 22.18 or later. Nothing else in these packages changed.

### Patch Changes

- Updated dependencies [0eeb9b5]
  - @endora-commerce/contracts@0.11.0

## 0.9.1

### Patch Changes

- 08dcbd9: An instance's five `module:*` entry points share a fourteen-line `runtime.ts`
  instead of a ninety-line one. `instanceOperatorRuntime` and
  `runInstanceOperatorCommand` are new on `@endora-commerce/platform/lifecycle`
  and hold the manifest resolution, the lazily opened `MikroORM` + `Redis` and
  the system scope that `endora new instance` used to render into a client's
  tree; the instance supplies the directory holding `apps/` and its own
  `mikro-orm.config.js`, and nothing else. `instanceManifestEntries` is exported
  with them and `cli/dispatch.ts` now reads it instead of carrying a second copy
  of the same three suppliers.

  R1.4's wiring budget goes from 248 lines over thirteen files to 176, which is
  what takes A14 of the instance acceptance criterion under the 250-line bound in
  `registry` mode, where the `.npmrc` puts eleven more lines in the count.

- Updated dependencies [5bfefe0]
  - @endora-commerce/contracts@0.10.0

## 0.9.0

### Minor Changes

- 471defd: A scaffolded instance's `.env.example` declares everything that instance reads,
  and the `.env` beside it is the file a client actually edits.

  `endora new instance` wrote a `.env.example` carrying the **five build inputs**
  and nothing else, while the platform declared 23 runtime inputs and nine module
  packages declared nineteen more. The instance acceptance criterion had been
  reporting the gap in its own output for weeks — _"supplied `DATABASE_URL`,
  `REDIS_URL`, `SESSION_COOKIE_SECRET`, `PUBLIC_API_BASE_URL`, `NODE_ENV` to the
  instance's own processes; its `.env.example` declares none of them, so a client
  who fills in the file the command wrote has nothing to put them in"_.

  The file is now derived, never listed: the **resolved platform's**
  `PLATFORM_ENVIRONMENT_INPUTS`, unioned with the `env` of every module manifest
  the run installed, scoped to the members it wrote, each entry carrying that
  declaration's own `describes` and its `requirement` sentence rather than a
  rewrite. A different `--module` set is a different file with nothing edited.

  Three further changes make the file reach the process that needs it.
  - **A `.env` is written**, holding the secrets the run generated
    (`cli-product.md` R2.5d — the `generable && secret` class, four of them over
    the default module set) and a **commented-out** placeholder for every other
    declared input. Commented, because Node's `--env-file` reads `NAME=` as the
    empty string and the platform's `??` fallbacks treat that as a value: a file
    of blanks turned twenty *unset*s into twenty empty strings and the acceptance
    run's health route answered 503 over a search engine that was running. A
    `.env` the operator placed there first is merged into, never rewritten.
  - **Every `node` script the backend member declares carries
    `--env-file-if-exists=../.env`.** Without it the file was inert: the root
    scripts are `pnpm -C backend run …`, so a `.env` at the root of the tree was
    read by nothing and a client who filled it in still could not start.
  - The next-steps block no longer says `cp .env.example .env`, which would now
    overwrite the generated secrets with empty strings.

  New in `@endora-commerce/contracts`: `unionEnvironmentInputs`, the join over
  several authors' declarations, first author wins. New in
  `@endora-commerce/cli`: `instanceEnvironmentInputs`, `declaredEnvironmentInputs`,
  `generableEnvironmentInputs`, `backendScripts`, and `parseEnvFile` /
  `renderEnvValue` / `writeEnvFile` re-exported from the package root.
  `ModuleCandidate` gains `env`, `PlanInput` gains `declared`, `existingEnv` and
  `generated`, `DeployInput` gains `declared`, and `loadModuleCandidates` returns
  `{ candidates, platformEnv }` instead of the map alone — all four are breaking
  for a caller that constructs one of those shapes, and `major` is refused in a
  `0.x` series (D-225).

- e6f053a: An overlay module is a whole lifecycle participant, a wrapped `asValue` no longer kills the boot,
  and the divergence report attributes the deployment's own registrations.

  **`@endora-commerce/platform`**
  - `composeApp`'s default composition — the one an instance takes, having no generated manifest
    index — resolves overlay module **manifests** from the same root it composes overlay module
    **entries** from. It passed `overlay: async () => []` to `resolveManifestEntries`, so a
    deployment's overlay module reached the container, the permission gate and the presence
    projection and never `lifecycleManifestRegistry`: no `module_registrations` row from the boot
    reconcile, no activation Setting, and nothing for an operator to switch it off against. Both
    seams now come off one `overlayModulesUnder(root, claims)` reader, so the id-collision claim set
    is asserted once over one array.
  - `ctx.di.decorate` over a registration awilix marks leak-safe and gives no lifetime — which is
    exactly `asValue`, and exactly what a composition root's `registerValues` produces for
    `commandBus`, `auditLogService`, `eventBus` and `emFactory` — registers the wrapper
    `.singleton()` instead of asserting TRANSIENT. Wrapping any of those names used to boot until
    the first singleton resolved it and then throw `AwilixResolutionError: … has a shorter lifetime
than its ancestor`, which made D-156.4 a ruling sanctioning an operation that could not be
    performed. Every other inner resolver keeps the lifetime it had, and a wrap reaching for a
    genuinely scoped registration still throws.

  **`@endora-commerce/cli`**
  - `endora generate`'s owner map now includes the container names the deployment's own overlay
    modules register, merged per deployment and keyed from each source's own module id. A client
    decorating a name their own overlay module registered was attributed to nobody and drew an
    `unowned-subject` finding whose remedy text — "Composition throws for it at boot" — was untrue
    of a tree that had booted.
  - `endora generate` evaluates the report's refusals and exits 2 on one, instead of rendering a
    report over inputs it could not read.
  - A seam call in an overlay module written in JavaScript, or in TypeScript with no `ModuleContext`
    annotation, is read: the first parameter of an exported `registerModule` is a context receiver,
    which is the loader's own contract rather than a naming convention. Such a client used to get a
    clean report over a tree full of decorations.
  - A new refusal: a rendering that both lists `registration:<module>:<name>` and reports
    `unowned-subject` for `<name>` is refused rather than printed.

- 9f9b1b3: `check:env-inputs` judges the module tree. Its population was the three trees a
  running Endora is made of — the backend's sources plus the platform's, the
  storefront's, the admin's — and every run printed the bound it could not reach:
  `not judged: 74 module packages`. That line is gone, because the walk now answers
  for them.

  A read resolves against the platform's declaration, the application tree's, and
  **the reading module's own** — never another module's. Two findings for the two
  ways that goes wrong: `undeclared-module-input`, a module read nothing declares,
  and `module-declares-a-platform-input`, a module restating a fact the platform
  already owns.

  Two more for the Settings-debt ledger (FR-004):
  `module-input-without-a-settings-verdict` and `stale-settings-verdict`, over
  `backend/scripts/ledgers/module-environment-inputs/`.

  `evaluateManifestEnvDeclaration` and `loadModuleVerdictShards` are new exports of
  `@endora-commerce/cli/rules/env-inputs.js`; `EnvironmentRead` and `EnvSourceFile`
  gain an optional `module`, and `EnvInputsInput` an optional `settingsVerdicts`.
  Every addition is optional, so an existing caller compiles unchanged.

- bf58f33: `endora new instance` writes example deployment files, and takes `--topology`.

  A scaffolded instance was handed **no deployment file at all** — no compose file, no nginx
  configuration, no `.env` for a running stack and no Dockerfile — while
  `instance-repository.md` R2.1 listed three of them as always present. A client asked for the
  owner's three-host topology wrote three deployment files from scratch.

  It now writes a `deploy/` directory derived from two axes and nothing else: the resolved
  member set, and `--topology single-host|three-host` (default `single-host`, an unrecognised
  value exits 1 naming the vocabulary).
  - `single-host` — `compose.prod.yml`, `.env.example`, `nginx.example.conf`.
  - `three-host` — `three-host/compose.{backend,storefront,admin}.yml` with one
    `.env.<host>.example` each. Every stateful service is on the backend host; the one
    `depends_on` edge that crosses a layer boundary is dropped rather than translated, and
    nothing replaces it.
  - Both — `deploy/README.md` and an example `Dockerfile` per image, whose every `--build-arg`
    and `ARG` is emitted from `instance-build-inputs.ts` rather than written.

  The admin files are written only when the admin member is. The topology is recorded in no
  file and read back by nothing: it selects which examples are written and the machine layout
  stays the client's.

  `nextSteps` now takes an optional third argument, the topology, and prints one additional line
  under `three-host`. `PlanInput` gains a required `topology`; `NewInstanceOptions` gains an
  optional `topology` string.

  Normative: `specs/122-layer-deployment-independence/contracts/layer-independence.md` §3, under
  owner ruling D-230.

- 6bd9ae9: A scaffolded instance runs the operator commands its modules declare, and can create the
  administrator that logs in to it (`specs/123-oss-install-experience/` G2).

  **The defect.** `endora new instance` reported `backend/src/cli.ts` as an omission, on the written
  reason _"the demo layer around it is exported under no subpath"_. A client's instance therefore had
  **no module-declared CLI command at all** — no `admin_users create`, no `search reindex`, no
  `_i18n reload` — so the admin bundle acceptance assertions A5 and A13 prove is built and styled had
  nobody to log in as. Half of that reason had already been discharged: `./demo` has been a declared
  subpath since `specs/110-instance-repository/` T119b. What was still unpublished was
  `backend/src/cli/demo-command.ts`, which `test/unit/kernel/host-residue-partition.test.ts` had
  ledgered as platform-shaped residue with a `retiredBy` naming exactly this move.

  **`@endora-commerce/platform`** gains the dispatch on the subpath that already carried half of it.
  `./cli` adds `runCli`, `dispatchCli`, `cliFailureExitCode` and `CLI_USAGE`; `./demo` adds
  `DEMO_HOST_COMMANDS`, `demoEntriesFrom`, `isDemoInvocation`, `parseDemoVerb`, `demoHelpFor`,
  `formatHostCommandList`, `ShadowedHostCommandError`, `NO_DEMO_COMPOSITION_NOTICE` and the
  `DemoCompositionLoader` shape. **No subpath is added and `PUBLISHED_SUBPATHS` stays at five** — both
  are host-internal under D-160.14, a module naming either is still `host-internal-subpath`, and
  `check:platform-surface` is green with no ledger key moved.

  What did **not** move is what names a path in the tree that installs the platform, which is
  `operator-half.md` §1.1's whole partition: a build's generated core index, its own `composeApp`, its
  demo-composition probe and the one directory holding `apps/`. All four are parameters of `runCli`
  with defaults an instance can take, so this repository's `backend/src/cli.ts` supplies four of them
  and a scaffolded instance's supplies one and is five lines.

  **`@endora-commerce/cli`** writes `backend/src/cli.ts` — six lines, `kind: 'wiring'` — and the
  `omitted.push` block is deleted rather than reworded, because an omission whose reason has been
  discharged must not survive as prose. The instance's manifests gain `cli` (the generic pass-through:
  any installed module's declared command is addressable with no file in the tree edited) and, derived
  from the resolved module set rather than written, `admin:create` when `admin_users` is installed.
  `nextSteps()` gains the administrator step after `module:install --all` and the demo step its own
  docstring has claimed was there since D-216.

  **No `demo:seed` or `demo:reset` script is written**, and G2's T2-D asked for both. D-216 is the
  owner's and is more specific than the task: _"a client scaffolding an instance for their own trading
  receives no demo artefact in a tree they own: no composition, **no script**, no example and no
  placeholder"_ — and it names where the capability does belong, which is the next-steps block.
  `pnpm run cli demo seed` reaches both verbs, so nothing is unavailable.

  Proved end to end rather than at plan level. On a scaffolded instance installed from tarballs into
  `os.tmpdir()`, with no checkout of this repository anywhere and no symlink back:
  `pnpm run cli --list` enumerates the six commands its installed modules declare plus the two host
  demo verbs, `pnpm run admin:create` exits 0, and the row lands in `admin_users` with an argon2id
  hash, `status=active` and a `platform_admin` role holding `["*"]`. **A15 is added to the instance
  acceptance criterion and is green** — `POST /api/v1/auth/admin/login` answers 200 with the admin
  session cookie set. It needed this change _and_ `fix/instance-500-pipeline`, which landed the same
  day, and it is the only assertion that measures their conjunction. Re-measured once more after
  feature 121 merged, the criterion reads `pass=11 fail=0 unmeasured=4 of 15` — no red at all. A15
  also corrects a premise
  three documents carry: the route is `/api/v1/auth/admin/login`, and `/api/v1/admin/auth/login`,
  which `research.md` §4.3/§4.4 and A4's own reason all name, is registered by nothing.

  Wiring cost, re-measured rather than computed from a delta: **237** lines over 12 files on the
  plan without the admin member, and **248 over 13 files on the created tree** with it, against
  R1.4's bound of 250 — two lines of headroom left.

- 5b808ea: `endora new instance` names the per-layer builds in the tree it writes. The root manifest gains
  `build:backend`, plus `build:admin` and `build:docs` for the members that were written, and the
  composite `build` is now the conjunction of exactly those entries — same value as before, in the
  same `backend, admin, docs` order, derived from one list rather than spelled a second time.

  Under D-230 the backend, the admin and the storefront are deployed to hosts of their own, on
  schedules of their own; a CI job on the admin host could not cite a command it had never been
  told, because the per-member commands existed only inside the composite's value.

  The emitted `README.md`'s command block is now rendered from the root manifest's own `scripts`,
  so it names every command the tree declares and no command it does not — `dev`, `module:status`
  and the three per-layer builds were all absent from it before.

  Normative: `specs/122-layer-deployment-independence/contracts/layer-independence.md` §2 R2.1.

- c63d640: `endora new instance` writes a documentation member, and `endora generate` renders its
  artefacts.

  **New exports.** `@endora-commerce/cli/lib/docs-artefacts.js` carries the documentation
  renderers — `docsRegistryOf`, `renderDocsSidebarFrom`, `renderModuleMapFrom`,
  `renderModuleReferencesFrom`, `collectDocsIntoSiteFrom`, `installedDocsModules` and the
  emitters underneath them. They were `backend/scripts/generate-composer.ts`', which no client
  can reach; the population is now a parameter and one program serves both hosts, exactly as
  `lib/admin-artefacts.js` does for the admin pair. `lib/module-packages.js` gains
  `publishedManifestEntryOf`, and `new-instance/docs-toolchain.js` exports `DOCS_TOOLCHAIN`.

  **Changed signature.** `runGenerate` is now `async` and returns
  `Promise<GenerateResult>`; the result gains `omitted`, `collected` and `swept`. A caller
  awaiting it needs no other change. An instance with an admin project but no documentation site
  — or the other way round — is now an **omission** the command names rather than a refusal; only
  a tree with neither member exits 1.

  **New behaviour.** A scaffolded instance gains a `docs/` member (four files: the manifest, a
  Docusaurus configuration, a sidebar and an intro page), the root `generate` script becomes
  `endora generate` rather than a forward to the admin member, and `build` reaches every member.
  `GENERATED_TREES` names the directories a client's `.gitignore` has to cover.

- ee80d6b: The divergence report can be rendered for an instance.

  `@endora-commerce/cli/lib/divergence.js` and `@endora-commerce/cli/lib/divergence-artefacts.js`
  are new subpaths carrying the derivation, the two renders and the assembly between them; they
  were `backend/scripts/lib/divergence.ts` and `backend/src/overlay/divergence-report.ts`, which
  no consumer outside this repository could reach.
  `@endora-commerce/cli/lib/registration-owners.js` moved with them.

  `endora generate` now renders `apps/<deployment>/divergence.generated.md` and `.json` beside
  the three artefacts it already wrote — one per deployment the instance holds. **Unlike the
  other three it is committed**: it is derived from the deployment's own overlay tree and its
  `divergence.ts`, so it is a fact about the client's repository rather than about their install,
  and the diff is where an upgrade that changes behaviour they depended on shows up.

  New exports on `lib/divergence-artefacts.js`: `renderDivergenceArtefacts`, `instanceComposition`,
  `readDivergenceDeclaration`, `seamsFromKernel`, `overlaySourcesUnder`, `walkAnalysableSources`,
  `overlayTreeSpellsASeamCall`, `INSTANCE_BOUNDARY_NOTES`, `unreadableCompositionReason`, and the
  two default artefact headers. `lib/port-registrations.js` gains `rootRegisteredNames`, the
  composition root's own registration spelling — `registerValues(container, { … })`,
  `container.register({ … })`, `composedModules.contribute({ … })` — which is a different
  predicate from `registeredNames` and is what tells _a root registers it_ from _nobody
  registers it_. `DivergenceInput` gains two optional fields, `hostNotRecorded` and
  `declarationPath`, both defaulting to what the derivation did before. `serializeDivergenceModule` and `renderDivergenceMarkdown` each
  take an optional trailing `header` argument; both default to what they emitted before, so no
  existing call changes what it produces. `lib/module-packages.js` gains
  `scanInstalledPlatformPackage`.

  An instance's report records all nine kinds exactly as this repository's does. What it cannot
  derive — the module behind a container name a composition root registers on that module's
  behalf — is written into the report's own `boundary.notRecorded` rather than left silent.

- a71344d: `endora new instance` writes the admin member, and `endora generate` renders what it is built from.

  **`@endora-commerce/cli`** — two new surfaces and one moved one.
  - `endora generate` is a new command. Run anywhere inside a scaffolded instance, it renders the
    admin contribution registry and the admin stylesheet enumeration over the module packages that
    instance installed, and reports every candidate the discovery excluded. Programmatically:
    `runGenerate({ cwd, dryRun })`, with `generateReport`, `findInstanceRoot`, `artefactIsCurrent`,
    `GenerateInputError` (exit 1) and `GenerateHostError` (exit 2).
  - `endora new instance` now writes `admin/` — `package.json`, `tsconfig.json`, `index.html`,
    `vite.config.ts`, `src/main.tsx` and `src/index.css` — and the workspace, the root scripts and
    the `.gitignore` follow. The member is still omitted, in the same grammar, when
    `@endora-commerce/admin-shell` or `@endora-commerce/admin-kit` does not resolve, or when a range
    one of them should have declared is not there; the omission now names which.
  - `@endora-commerce/cli/lib/admin-artefacts.js` and `@endora-commerce/cli/lib/tailwind-sources.js`
    are new module specifiers. They hold the two artefacts' renderer, which this repository's
    `composer:generate` and a client's `endora generate` now share; the emitted bytes are unchanged.

  **`@endora-commerce/admin-shell`** — `AdminRoot` is a new export: the four wrappers `App` has to be
  mounted inside, which a project used to have to reproduce. Three of the four are this package's
  requirements rather than the project's, `unstable_useTransitions={false}` most of all — without it
  every module screen's URL changes and the outlet does not, with no error anywhere. `App`,
  `AuthProvider` and `registerAdminServiceWorker` are unchanged and still exported.

  The package now declares `vite`, `@vitejs/plugin-react`, `tailwindcss` and `@tailwindcss/vite` as
  **optional** peer dependencies. Nothing is required of an existing consumer that already has them;
  what they add is a statement, readable by a tool, of what kind of application a host that mounts
  this shell is.

  **`@endora-commerce/mod-settings`** — `ConfigurationReferenceInput` loads
  `@endora-commerce/mod-credentials`' preview modal lazily. `credentials` is an optional peer, so an
  admin bundle built in a tree that did not install it previously failed at build time on a named
  import of an unresolved stub, taking every module's screens with it over one button. The render was
  already gated on the module's presence and is unchanged.

- 3411727: `relativeLinksIn` now reports whether a link left the modules category.

  `RelativeLink` gains `leavesCategory: boolean`. `docId === null` alone did not
  say this: a link that climbs above the category (`../architecture/x.md`) and a
  link that resolves to the category root both came back with no doc id, and a
  consumer could not tell them apart. The first names a page only the host
  repository's own site tree has and is broken in every instance; the second names
  a page the generator writes into every instance.

  Consumers reading the field: none is required to. Existing code that reads
  `target` and `docId` is unaffected; code that constructs a `RelativeLink`
  literal must add the field.

### Patch Changes

- 670851a: `endora new instance` declares each `@endora-commerce/*` package at **that package's own**
  version, not at the platform's.

  Every module entry in the scaffolded root `package.json` was written as `^<platform version>`.
  That is correct only while a release moves every package together, and a release does not: of the
  packages published on 2026-09-11, 68 moved to `0.8.0` and 15 to `0.7.1`. A tree scaffolded from
  such a release asked a registry for a version that does not exist, and the first `pnpm install`
  in it failed:

  ```
  ERR_PNPM_NO_MATCHING_VERSION  No matching version found for @endora-commerce/mod-addresses@^0.8.0
  The latest release of @endora-commerce/mod-addresses is "0.7.1".
  ```

  The version now comes from the manifest of the package the command **resolved beside the target
  directory** — the same manifest, on the same install, that the platform will read when it composes
  that instance — so the tree a client gets back is pinned to what they already have. Nothing about
  the platform entry changes: it was, and remains, `^` over the platform's own version.

  **Regenerate a scaffolded instance, or edit its root `package.json`.** A tree written by an earlier
  build carries one range per module that may name a version its package never published; the ranges
  are the only affected file, and every other entry in the manifest is unchanged.

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [c1d281f]
- Updated dependencies [52c2bfd]
  - @endora-commerce/contracts@0.9.0

## 0.8.0

### Minor Changes

- 77772dc: New shared library `@endora-commerce/cli/lib/delegated-composer.js`: _"this
  composition root does not compose, it hands its composition to somebody — where is
  that somebody's source?"_

  A composition root used to be one file. Since feature 109's Phase 1c
  `backend/test/helpers/test-server.ts` supplies a `PlatformComposition` and
  `@endora-commerce/test-kit/server` performs the composition — `registerValues`,
  `composeModules`, the two Redis clients, the contribution window, the boot phase,
  `buildServer`. Every instrument whose subject is _what a root supplies_ therefore has
  to follow the delegation or start measuring half a composition, and the failure is
  silent in the worst direction: it reports the delegating root as registering nothing.

  Measured on the merge request that made the harness the kit's first caller,
  `check:port-dependencies` reported **16 root issues** — `redis`, `eventBus`,
  `commandBus`, `apiInterceptors`, `resolvedModuleRegistry` and eleven more "registered
  by production only" — every one of them a name the harness composition does register.
  Both remedies it printed were wrong: a `ROOT_DIVERGENCE_ALLOWED` entry states that the
  two compositions genuinely differ on that name, and _"register it in both roots"_ asks
  for something already done.

  `delegatedComposerOf(rootSource, rootPath, repoRoot, binding)` follows the specifier a
  root imports `binding` from back to that composer's **source** directory — through the
  workspace member's own `exports` map and its `tsconfig.build.json` emit layout, so no
  package name, no `dist` and no `src` is written down (D-100), and reading the artefact
  cannot hold a run to the previous build (D-164). `delegatedSupplyFields` reads which
  option field that composer spreads into its own `registerValues`, and
  `delegatedSuppliedNames` collects the names a root hands over through it — because a
  delegating root supplies its host values as _data_, which no call-shape reader sees.

  Five refusals, each an exit-2 for its caller rather than an empty answer, with
  `delegationRefusalMessage` writing the sentence: the binding is imported by nobody, no
  workspace member owns the specifier, the package declares no such subpath, no source
  under its `rootDir` emits the target, and the composer's directory holds no source.

- 211060c: `platform-surface` gains a second consumer population: the application's own
  relative reaches into the host package.

  The rule was already _a reach into the host names a published subpath or a
  declared host-internal one, never a file inside the package by relative path_.
  It was asked of **modules** only, and the consumer that writes the most such
  reaches — the application — was outside the population by construction:
  `moduleIdOf` answers `null` for every one of its files, so a `violations=0` was
  honest about a population that did not contain them. On this repository's tree
  that hid 84 reaches, every one of which resolves in the checkout and in no
  instance built from published packages.

  New exports on `@endora-commerce/cli/rules/platform-surface.js`, all additive:
  - `scanApplicationReaches(input)` and `checkApplicationReaches(input, ledger)` —
    the pure analysis, over source text, file keys, barrel-derived surface and the
    two platform roots, so a fixture enters where a run does;
  - `canonicalPlatformFile(joined, input)` — the canonicalisation. It drops the
    member-relative path's **first segment**, whatever it is, and re-roots the
    remainder at the platform's source root, so `dist/x.js` and `src/x.ts` are one
    key and the word `dist` appears nowhere in the analysis;
  - `applicationReachRefusal({ canonicalTargets, applicationFiles })` — the two
    exit-2 refusals this half owns, both of which fail in the direction that
    produces a clean result;
  - `hostReachCoverage(ledger, onDisk, opened)` — the `sources=host-reaches:<n>/<n>`
    floor, derived from the ledger rather than from a count, and `null` rather than
    `expected: 0` once that ledger empties;
  - `LedgeredHostReach` — `{ reason, retiredBy }`, with no `permanent` member: this
    ledger is expected to empty, and an entry saying "this reach is correct" would
    mean the predicate has outgrown its population.

  **Two changes to existing shapes, and both can break a consumer that writes the
  type rather than reading it.** `PlatformSurfaceFindingKind` gains
  `'relative-host-reach'`, so an exhaustive `switch` over it no longer covers every
  member; and `PlatformSurface` gains a required `publishedBy` field —
  `<target file>` to the barrels that publish it, the provenance the merge in
  `publishedSurface` was dropping. It is what turns a target into an address, so a
  remedy can name `@endora-commerce/platform/kernel` instead of saying only that
  the reach is wrong. A consumer that builds a `PlatformSurface` literal by hand
  adds the field; one that calls `publishedSurface` gets it for nothing.

  `PlatformSurfaceFinding` also gains an optional `publishedAs`, carried by the new
  finding and by nothing else.

  The estate entry for `check:platform-surface` gains a second `partial`,
  `application-host-reach`: an installed module package has no application tree, so
  this half has no subject there and is declared vacuous rather than counted zero.

  Normative: `specs/115-lifecycle-container-move/contracts/host-reach-check.md`.

- a6a9d30: `composeApp` is the platform's, and it takes a deployment's contributions as a callback.

  `@endora-commerce/platform/composition` gains `composeApp`, `ComposeAppOptions`,
  `ComposeAppHandle` and `ComposedAppContext`. It performs the whole assembly a deployment used
  to write out — refuse a boot with no `PUBLIC_API_BASE_URL`, open the ORM, build the container,
  register the host values, load module presence, compose the settings and sales-channel kernels,
  run `composeModules` once, open the contribution window once, install the request-scope hook,
  reconcile the settings manifests, run the boot phase once, assemble the error envelope — and
  returns a handle you pass straight to `buildServer`.

  Everything a deployment cannot share reaches it through options, and every one of them is
  optional:

  ```ts
  const composition = await composeApp({ deploymentRoot });
  ```

  is a complete composition of whatever module packages are installed. Supply
  `composition.modules` / `composition.manifests` / `composition.orm` when your build has
  compiled-in modules and committed registries, `contribute` for values only your deployment can
  supply, `values` for host names no module defaults, `buildTenantContext` for the actor mapping,
  `plugins` / `scopedPlugins` for route plugins on either side of the request scope, and
  `decorationOrder` / `declaredOmissions` for what your deployment's `divergence.ts` declares.
  Omitting `composition` entirely means "no compiled-in half", which is what an instance is: its
  modules, entities and migrations are the packages it installed.

  `contribute` runs **after** the twenty contributions the platform makes itself, so a deployment
  can still overwrite one; it runs inside the single contribution window (D-45, issue #52), so a
  contribution made after the boot phase has started still throws `ContributionWindowClosedError`.

  `AppComposition` and `AppOrmLifecycle` are exported from the module but deliberately not from
  the barrel: a caller builds those object literals without naming either type.

  `endora new instance` renders `composeApp({ deploymentRoot })` in the backend member's
  `index.ts` and `worker.ts`, with `deploymentRoot` derived from the entry point's own location —
  and renders no contribute callback, because a client's tree holds no composition root.

- ca43192: `EnvironmentInput` gains a required `addressOf`, and the CLI stops guessing which of a
  storefront's variables names a backend from the shape of the value.

  **Why.** Two programs ask _"which of these variables names the backend"_ — `endora new
storefront`, whose next step tells an author to point them at theirs, and that command's
  acceptance criterion, which does the pointing. Both answered it by reading
  `storefront/.env.example` for a value that looked like an absolute `http(s)` URL. That is
  right only while such a file declares no address but the backend's, and the reference
  storefront now declares its **own** public origin (`NEXT_PUBLIC_SITE_URL`) there — so the
  old predicate would have told a client, in a file they own outright and nobody revisits,
  that the shop's canonical origin "names the backend this storefront talks to".

  `addressOf` is a declaration of what a value **is**: which member of the instance it is
  the address of, or `null` where it is the address of none.

  **If you ship a declaration** — an application's `environment-inputs.mjs`, or the
  platform's — every entry needs the field. It is required rather than optional on purpose:
  an optional one is forgotten exactly once, by whoever adds the next address, in silence.
  Zod refuses a declaration without it at `loadTreeDeclaration`, so the failure is a
  sentence naming the entry rather than a variable that quietly stops being configured.

  ```diff
   {
     name: 'NEXT_PUBLIC_API_BASE_URL',
     requirement: { kind: 'required' },
     secret: false,
     generable: false,
     owner: { kind: 'application', application: 'storefront' },
     consumers: ['storefront'],
  +  addressOf: 'backend',
   },
  ```

  `null` is an answer and not an absence. A third party's address is `null` —
  `DATABASE_URL` and `REDIS_URL` are addresses, of a database and a cache, and neither is a
  member of the instance — and so is a value naming _several_ origins, `CORS_ALLOWED_ORIGINS`
  being the worked example: "the address of" is singular.

  **`@endora-commerce/contracts`** adds `addressVariablesFor(inputs, member)`, the one
  derivation both consumers take.

  **`@endora-commerce/cli`** replaces `backendAddressVariables(envExampleText)` with
  `addressVariables(declared, member)`, over a loaded declaration rather than over
  `.env.example` text. `backendAddressVariablesOf(dir)` keeps its name and its meaning and
  is now **async**, because it loads that directory's own declaration; there is a
  `storefrontAddressVariablesOf(dir)` beside it. `envExampleDeclarations` and
  `envExampleDeclarationsOf` are unchanged — the file is still the storefront's worked
  example of its _values_.

  ```diff
  -const names = backendAddressVariables(readFileSync('.env.example', 'utf8'));
  -const names = backendAddressVariablesOf(storefrontDir);
  +const names = await backendAddressVariablesOf(storefrontDir);
  ```

  `STOREFRONT_DOMAIN` also becomes a per-instance build input in
  `@endora-commerce/cli/lib/instance-build-inputs.js`, supplying the storefront build's
  `NEXT_PUBLIC_SITE_URL`. A pipeline rendered from that declaration gains one
  `--build-arg`; one that does not pass it builds a storefront whose canonicals, sitemap and
  `robots.txt` name `http://localhost:3000`.

  **`@endora-commerce/platform`** only annotates its own twenty-one declared inputs; no
  exported behaviour changes.

- fd7db00: Added the environment-input declaration, and the four-tier input resolution every
  scaffolding command now shares.

  **`@endora-commerce/contracts`** publishes the shape:
  `EnvironmentInput`, `EnvironmentInputSchema`, `EnvironmentInputsSchema`,
  `EnvironmentConsumer` / `ENVIRONMENT_CONSUMERS`, `EnvironmentRequirement`,
  `EnvironmentInputOwner`, `LocalizedSentence`, and three predicates —
  `isReadByAnyOf`, `scopeToMembers` and `isRequiredGiven`. One entry per environment
  variable a running platform reads: what it configures, in both shipped languages;
  whether it is `required`, `requiredWhen` another input holds a value, or `optional`
  with a sentence saying **what is lost**; whether it is a secret; whether a command
  may generate it; who owns it; and which trees read it.

  There is deliberately **no `default` field**. A declaration that could carry one
  would become another home for an invented value, which is what the provenance line
  below exists to make impossible.

  **`@endora-commerce/platform`** declares the 21 inputs the host and the platform
  read, on a new `./env` subpath:

  ```ts
  import { PLATFORM_ENVIRONMENT_INPUTS } from '@endora-commerce/platform/env';
  ```

  The subpath is host-internal — declared, resolvable by a CLI and by the host, and
  nameable by no module. A module declares its **own** inputs in its manifest, and the
  shape it does so in is `@endora-commerce/contracts`'.

  **`@endora-commerce/cli`** resolves those inputs, in one fixed order that is not
  configurable: an explicit `--<input>` flag, then a `.env` already placed in the
  target directory, then an interactive prompt, then a refusal. `endora new
storefront` takes it first, and writes the answers into the copy's own `.env`.

  Three properties are contract rather than behaviour:
  - **the tool invents no value.** Every run prints one provenance line —
    `[inputs] resolved: total=5 flags=5 env-file=0 prompted=0 generated=0 defaulted=0`
    — whose `defaulted` count is the _residue_ of the four tiers rather than a counter
    nothing increments, so a value from outside them shows up in the arithmetic
    instead of disappearing;
  - **no command blocks on a question nobody can answer.** A prompt is issued only
    when stdin and stdout are both TTYs, `--non-interactive` and `--dry-run` are
    absent and no CI marker is set. Otherwise a missing required input is exit `1`
    naming **every** missing input and the flag that supplies each, in one refusal;
  - **the one class of value a command may generate is a cryptographic secret** whose
    declaration marks it `generable` — written into the target's `.env` where the
    operator can read it, named in the provenance line, and printed nowhere.

  **If you call `runNewStorefront` directly**, it now resolves inputs and will refuse
  a run that has none and cannot ask:

  ```diff
  -await runNewStorefront({ dir: target, cwd });
  +await runNewStorefront({
  +  dir: target,
  +  cwd,
  +  inputs: { NEXT_PUBLIC_API_BASE_URL: 'https://api.example.com', /* … */ },
  +});
  ```

  `MissingInputsError` is the refusal; `DeclarationLoadError` is a tree whose
  declaration could not be read, which is exit `2` rather than `1`. A target
  directory holding nothing but a `.env` is now accepted, which is what makes the
  second tier reachable for that command.

- 51a5fae: Two derivations for an instance's build-time artefacts (`specs/110-instance-repository/`
  Phase 1).

  `installedModulePackages(instanceRoot)` and `scanInstalledModulePackages(instanceRoot)` answer
  "which module packages did this instance install" over a `node_modules` tree, alongside the
  existing `discoverModulePackages(repoRoot)`, which answers it over workspace members. Both
  produce the same `ModulePackage` shape and share one `exports`-map derivation of how an
  artefact names a file inside a package, so a generator can render the admin contribution
  registry and the documentation navigation over either population without a second
  implementation. A candidate whose real path leaves the `node_modules` it was reached through —
  a `pnpm link`, a `link:` dependency, a workspace member — is excluded and **reported**, which
  is the rule the running platform already applies.

  `INSTANCE_BUILD_INPUTS` (`@endora-commerce/cli/lib/instance-build-inputs.js`) declares the four
  per-instance build inputs — `DEPLOYMENT`, `API_DOMAIN`, `SALES_CHANNEL_CODE`, `DEFAULT_LOCALE` —
  with each input's meaning, example, default and the build argument each image reads.
  `buildArgFlags(target)` emits the `--build-arg` flags one image build takes.

- 6521134: Make a scaffolded instance able to migrate, compose and install its own module set.

  **`@endora-commerce/cli`.** `endora new instance` wrote every root script as
  `pnpm --filter backend run <x>` while the member it delegates to is named
  `<name>-backend`: pnpm matched no project, printed `No projects matched the
filters` and exited **0**, so `migrate`, `build`, `start`, `dev` and the five
  `module:*` scripts were silent no-ops. They are now `pnpm -C backend run <x>`,
  which names the directory `pnpm-workspace.yaml` declares and exits 1 when the
  directory or the script is missing. The five generated `module:*` entry points
  now close the ORM and Redis handles they open and exit — they previously printed
  their answer and hung forever — and run inside a system scope, as the host's own
  scripts do. The next-steps block and the generated README now name
  `pnpm run build` and `pnpm run module:install --all`, the two steps a client
  needs and was not told about.

  **`@endora-commerce/platform`.**
  - `configuredEntitiesFrom` and `discoverConfiguredMigrations` now merge the
    platform's **own** six entity classes and twelve migrations, published as
    `PLATFORM_ENTITIES` and `PLATFORM_MIGRATION_ENTRIES` on `./db`. A host that
    already names them — this repository's generated registries do — is unchanged:
    the merge is an identity de-duplication over the same objects. An instance
    supplies `coreEntities: []` and `coreEntries: []` and previously therefore ran
    none of the platform's own schema.
  - `resolveManifestEntries` and `composeApp`'s default composition now contribute
    `_lifecycle`, whose sources are this package's. An instance ships no generated
    manifest index, so it composed `_lifecycle` nowhere and its boot refused with
    `not-shipped: _lifecycle`.
  - `composeApp` now contributes a default `lifecycleManifestRegistry`. Both
    composition roots in the Endora repository override it; an instance supplies
    no contribute callback, so the name resolved to nothing and the boot died in
    `_i18n`'s bundle reconcile.
  - `module:install` accepts **`--all`**: every registered module that is not
    already installed, in the dependency order `ModuleDepGraph` computes. An
    instance's modules are installed packages, whose `module_registrations` rows no
    boot writes, and the single-module command refuses on unmet dependencies —
    so there was no performable way to install a scaffolded set.
  - `PackageSchemaContribution` gains a required `dependencies` field, read from
    the package's own manifest. `configuredMigrationsFrom` used to fall back to
    `[]` for any module id the host's committed index did not carry; in an
    instance that is every module, so the per-module migration order degenerated to
    the tie-break. Construct one and you must now supply the field.
  - `CORE_MODULE_ID` is declared in `./db`'s `platform-schema.ts` and re-exported
    from its previous home unchanged.

- 304f6d8: **`@endora-commerce/platform` gains a `./lifecycle` subpath, and it is not public API** (D115-4; `specs/115-lifecycle-container-move/contracts/operator-half.md` §5).

  It carries `_lifecycle`'s operator surface — the orchestrator and its `LifecycleError`, the lifecycle lock, the dependency and gating graphs, the deactivation ledger, the manifest loader, the static registry, the presence loader, the module origin helpers, the module's own `registerModule`, `manifest` and admin routes. The set is derived rather than curated: it is exactly the fourteen platform-lifecycle files the application reaches today by relative path into `packages/platform/dist/`, so every one of those reaches has an address to be written as instead.

  **Nothing became public API.** `./kernel`, `./http`, `./tenancy`, `./commands` and `./events` are unchanged, and `PUBLISHED_SUBPATHS` stays at five. `./lifecycle` joins `./composition` and `./migrations` as **host-internal**: declared by the `exports` map, so the host, its five `module:*` entry points and the test kit resolve it, and carried by no published barrel, so `check:platform-surface` reports a module naming it as `host-internal-subpath`. **No module may name it** — this surface drives the platform's presence axis, and a module that could name it could install, uninstall, enable or disable its siblings. A symbol graduates to a public barrel in the merge request that first gives it a module-package production consumer, and leaves this one in the same merge request.

  `@endora-commerce/cli` publishes `HOST_INTERNAL_SUBPATHS` from `lib/platform-surface.js`: the host-internal class as a record of subpath → the reason it is not public API. It was a literal inside one assertion, then a bare set duplicated across two test files with the reasons in the prose of one of them. **If you enumerate the host's subpaths**, read `HostPackage.declaredSubpaths` for what the manifest declares and this record for which of them are host-internal; the published five stay `PUBLISHED_SUBPATHS`. Nothing is removed and no signature changes.

- 39e17ce: `endora new instance <dir>` — the command that writes an instance repository.

  New export `runNewInstance(options)` from `@endora-commerce/cli`, with
  `InstanceHostError` / `InstanceInputError` (each carrying the refusal class its
  exit code is read off), `resolveInstanceHost`, `loadModuleCandidates`,
  `resolveModuleSet` and `planInstance`.

  It writes a workspace whose root `package.json` **is** the module list, a
  deployment directory and a backend member of entry points, and copies nothing —
  so unlike `endora new storefront` there is no rewriting step and no outward
  reference to repair. With no `--module` it writes the smallest set that composes
  (the modules whose manifest declares `activation.nonDeactivatable`, closed over
  the manifests' own `dependencies`); with `--module <id>` it writes that set
  unioned with its closure. `--deployment <name>` names the deployment directory,
  `--registry <url>` writes an `.npmrc` naming the scope with the token as an
  environment reference, and `--dry-run` reports every file, the resolved set with
  its closure and every omission while writing nothing.

  Everything it needs is derived from what a client's machine can see: the scope
  and `engines.node` from this package's own manifest, the ranges from the
  `@endora-commerce/platform` installed beside the target, the module manifests
  from the packages themselves. It refuses in eight classes — an occupied target,
  an uncomposable set, an unknown module id and a bad deployment name at exit `1`;
  an unreadable registry, an unresolvable platform version, an unreadable package
  manifest and an undeterminable CLI version at exit `2`.

  The admin member and the host CLI dispatcher are reported as omissions rather
  than written: the first is `contracts/instance-tree.md` §2.4's, the second has no
  published entry point until that feature's Phase 2 lands.

- dcface9: Complete the host-internal `./composition` barrel, and give the demo-data layer
  `./demo`.

  Both are **host-internal** subpaths (D-160.14): they are declared by the
  `exports` map, so `node` and `tsc` resolve them for a composition root, a host
  CLI and a test kit — and they are not public API, so `check:platform-surface`
  answers a _module_ that names either one with `host-internal-subpath`.
  `PUBLISHED_SUBPATHS` is unchanged at five and no published barrel gains a name.

  **`@endora-commerce/platform`**

  `./composition` gains twelve names, every one of them a symbol
  `kernel/index.ts`' own header already enumerated as excluded — _"the composition
  machinery … and the errors they raise"_:

  ```ts
  import {
    registerErrorEnvelope, // http/error-envelope.ts
    parseTrustedProxy, // http/trusted-proxy.ts
    type TrustedProxy,
    ModuleCompositionError, // kernel/compose.ts
    type ModuleEntry,
    createModuleContext, // kernel/module-context.ts
    createModuleRegistrationSink,
    type ModuleRegistrationSink,
    AmbiguousDecorationError,
    ForeignDecorationError,
    PackageDecorationNotOfferedError,
    type AdminActorPromotion, // kernel/ports/require-admin.ts
    absolutizePublicUrl, // kernel/public-api-base-url.ts
  } from '@endora-commerce/platform/composition';
  ```

  `./http` carries `HttpError`, which is what a module _raises_, and not the
  registration that attaches the envelope to an app — a module owns no app to
  attach one to. `./kernel` carries `RequireAdminFactory` and
  `PublicApiBaseUrlNotConfiguredError`, which are what a module reads; the
  promotion hook and the absolutiser are what a root _supplies_.

  `./demo` is new. It carries `runDemo`, `unwrapDemoFailure`, `formatDemoReport`,
  `mustBeNonProduction`, `TEST_DATABASE_NAME_PATTERN`, `DEMO_SEED_SCOPE_REASON`,
  `DEMO_RESET_SCOPE_REASON` and the four types those name. `packages/platform/src/demo/`
  was the one platform directory with a barrel and **no subpath at all**, so its
  consumers reached `packages/platform/dist/demo/index.js` by relative path — a
  specifier that resolves in the monorepo and in no installed instance, which for
  this directory means a demo an instance cannot run.

  **The demo barrel exports eighteen fewer names than the directory declares**, and
  under `exports` that is not a removal: none of them was reachable from outside
  the package before, because there was no subpath. `planDemoRun`,
  `classifySeedTarget`, `createDemoPackageResolver`, `DemoRunFailedError`,
  `demoBodyFromPackage`, `DemoPackageShapeError` and the plan and run-result shapes
  stay internal until something asks for one by name. Adding a name back is not a
  breaking change.

  **`@endora-commerce/cli`**

  `HOST_INTERNAL_SUBPATHS` gains a `demo` member with its reason. The record is
  what `check:platform-surface` and `test/unit/kernel/published-surface.test.ts`
  both read, so a subpath cannot join the class without a written statement of who
  may name it and why.

- aa0a556: `declaredVariablesOf(storefrontDir)` — every variable a storefront's own process reads,
  off its own declaration.

  **Why a third derivation over the same file.** `backendAddressVariablesOf` and
  `storefrontAddressVariablesOf` answer _which of these names a member_, a subset chosen by
  `addressOf`. This one is the whole population, scoped with `scopeToMembers` to the member
  that runs there, and it is for a caller that **spawns** a storefront's toolchain rather
  than one that configures it.

  That caller exists, and the reason it needed this is worth stating: Next loads a `.env`
  and does **not** override a variable the process already carries. So any of these names
  present in a parent's environment silently displaces the value written into the copy's own
  `.env` — and a harness that passed its environment on wholesale measures its own
  configuration while reporting on the command's.

  ```ts
  import { declaredVariablesOf } from '@endora-commerce/cli';

  const declared = await declaredVariablesOf('/tmp/instance');
  // -> the names this storefront's process reads, in declaration order
  ```

  The measured case was `NODE_ENV`. `endora new storefront`'s acceptance criterion inherited
  its own environment into the instance's install, build and boot; a CI job set
  `NODE_ENV=development` job-wide and correctly, for the **backend** it booted; and
  `next build` inlines `process.env.NODE_ENV` as `"production"` into the server bundle it
  emits while the render worker reads the real one — two copies of Next's vendored pages
  runtime, two `React.createContext()` calls, and an `<Html>` looking for a provider
  installed on the other one. The build failed with
  _"`<Html>` should not be imported outside of pages/\_document"_, which names nothing true,
  in every CI run that criterion has ever had. Nothing of this repository's is involved: a
  four-file `app/` fails identically. What the repository _can_ do is stop handing a client's
  build an environment that is not the client's, and this is the derivation that makes the
  population the storefront's own declaration rather than a list of variable names somebody
  maintains.

  Additive. No existing export changes shape.

- 9e00c89: Publish the two derivations a caller needs to supply `endora new storefront` with
  the inputs it requires.

  Since the storefront's invented defaults went, the command resolves five required
  inputs in four tiers and refuses a non-interactive run that supplies none. A
  caller that has to _supply_ them needs the same population the command will
  _demand_, and deriving it a second time is two answers waiting to disagree —
  which is how this repository's own acceptance criterion came to invoke the
  command with no inputs at all.

  Three additions, all additive:

  ```ts
  import {
    storefrontDeclaredInputs, // the reference storefront's declaration,
    // scoped to the one member the command writes
    envExampleDeclarationsOf, // every declaration that copy's `.env.example` makes
    flagFor, // SESSION_COOKIE_SECRET -> --session-cookie-secret
  } from '@endora-commerce/cli';

  const declared = await storefrontDeclaredInputs(repoRoot);
  const example = envExampleDeclarationsOf(referenceDir);
  const argv = [flagFor('BACKEND_BASE_URL'), example.get('BACKEND_BASE_URL')];
  ```

  `storefrontDeclaredInputs` deliberately does not filter by requirement:
  `isRequiredGiven` reads a conditional requirement against the values a run has in
  hand, so which inputs are required is a property of the invocation rather than of
  the declaration.

  `envExampleDeclarations` / `envExampleDeclarationsOf` are the parser
  `backendAddressVariables` already ran, now named and exported —
  `backendAddressVariables` is defined over it, so the two questions asked of that
  file cannot come to disagree about what it says. One behaviour changes at the
  edge: a key whose **last** assignment is blank is no longer a declaration, in
  either answer. That matches `inputs/env-file.ts`, where a blank value does not
  resolve an input.

- d79a89f: `endora new storefront` now tells its author which variables the copy reads to find a
  backend, and exports the derivation that answers it.

  The step used to read _"set `PUBLIC_API_BASE_URL` (and the rest of `.env.example`) to the
  backend this storefront talks to. Nothing in the copy points at a backend."_ Both
  sentences were wrong. `PUBLIC_API_BASE_URL` is the **backend's** own variable — the public
  origin its payment-gateway callbacks are built from — and no file in the storefront has
  ever read it; and the copy does point at a backend, because every fetcher falls back to a
  compiled-in `http://localhost:3001` when the environment names none. So an author who
  followed the step had a storefront quietly talking to that address, with no error
  anywhere to say so.

  The step now names the variables the copy declares in its own `.env.example`, says that
  the fetchers fall back rather than refuse, and says which of them Next inlines at build
  time so they are set before `pnpm run build` rather than after.

  **New exports**, for a consumer that needs the same answer — the acceptance criterion for
  this command is the first:
  - `backendAddressVariables(envExampleText: string): readonly string[]` — every
    declaration whose value is an absolute `http(s)` URL, in declaration order. Pure over
    text.
  - `backendAddressVariablesOf(storefrontDir: string): readonly string[]` — the same answer
    read off a directory; a storefront with no `.env.example` answers with nothing rather
    than refusing.
  - `ENV_EXAMPLE_FILE` — the file name both read.

  Nothing is removed and no existing signature changes.

### Patch Changes

- 03dec57: `HOST_INTERNAL_SUBPATHS` gains `packages` and `overlay`, each with the sentence saying why it
  is not public API (`specs/110-instance-repository/` T113 and T114). Every consumer of
  `@endora-commerce/cli/lib/platform-surface.js` derives the two classes from this record, so
  `check:platform-surface`, `published-surface.test.ts` and `host-package.test.ts` all follow
  without a second list. `PUBLISHED_SUBPATHS` is unchanged: nothing became public API.
- 9eb0cb6: The static-check estate manifest gains `check:demo-data-budget` —
  `specs/113-module-owned-demo-data/` FR-016, a per-module budget on shipped non-`.ts` demo
  assets.

  `scope: 'package'`, tier `A`: a module's demo layer is located from that module's own
  manifest artefact and measured in that module's own source tree, so nothing about the
  answer needs a sibling, an owner map or an application.

  Its `host` is `pending`, and the phase is named rather than numbered because what a
  package-scope host waits for is neither of tier B's two halves. It is a **relocation**:
  _"does this file ship"_ has exactly one owner since D-218 —
  `scripts/lib/runtime-assets.mjs`' `classifyAssetFile`, the same function
  `copy-package-assets.mjs` and the manifest generator ask — and that file sits at the
  repository root, outside every package. A host here cannot reach it without a second copy
  of the classification, which is precisely the defect D-218 closed.

  Two `partial` signals are declared: the accepted per-module floors are this repository's
  ledger, and `undeclared-demo-assets` probes layer paths derived from _other_ modules'
  declarations, neither of which a lone package supplies.

- f05592f: `endora new instance` writes a backend that compiles.

  The template named three platform symbols that no barrel exports, three times each, so every
  scaffolded tree failed `tsc` on two of its ten backend files — a tree a client is meant to own
  and never to have written:

  ```
  src/mikro-orm.config.ts: TS2305 '@endora-commerce/platform/composition'
      has no exported member 'configuredEntities'.
  src/mikro-orm.config.ts: TS2305 '@endora-commerce/platform/composition'
      has no exported member 'configuredMigrations'.
  src/module-commands/runtime.ts: TS2724 '@endora-commerce/platform/lifecycle'
      has no exported member named 'resolvedManifestEntries'.
  ```

  The ORM configuration is now `configuredEntitiesFrom`, `discoverConfiguredMigrations` and
  **`mikroOrmConfigFrom`** on `@endora-commerce/platform/db` — the third name matters as much as
  the two corrected ones, because the file it replaces built its own `defineConfig`, which
  compiles and then creates tables under MikroORM's default naming with no `Migrator` extension
  registered: a tree that would have type-checked and failed at the first `pnpm run migrate`.
  The operator runtime assembles the `ManifestSources` that `resolveManifestEntries` takes, with
  `core: []` — an instance ships no generated manifest index, so its modules are its deployment's
  overlay modules plus the packages it installed — reaching `activeOverlayModulesRoot`,
  `overlayModuleIdsUnder` and `overlayModuleManifestsUnder` on `./overlay` and
  `discoverPackageModuleManifests`, `installedPackageModuleIdClaims` and `nodeModulesRootsFor` on
  `./packages`. It is the same shape the platform's own `defaultComposition` assembles.

  **If you scaffolded an instance with an earlier build**, re-scaffold into an empty directory and
  copy across `apps/<deployment>/` and any edits of your own, or replace those two files with the
  ones a current `endora new instance --dry-run` prints. Nothing else in the tree changed.

  The guard is `packages/cli/test/new-instance/template-reconciliation.test.ts`, which reconciles
  every platform name the template writes against the barrel carrying the subpath it writes it on.
  It is at symbol granularity deliberately: `./composition` and `./lifecycle` are both declared
  subpaths, so a reconciliation of the specifier alone passes over all three of the errors above.

- ec09593: `./cli` — the host's side of a module-declared operator command.

  Everything a `<module id> <command name>` invocation decides with no process and no
  database is the platform's now (`specs/110-instance-repository/` T117, FR-013): the
  enumeration of every command the resolved manifest set declares, the two refusals a
  declaration can earn, the lookup, the `--list` and `--help` renderings, and the
  find-gate-invoke that decides presence from the module that **declared** the command,
  first and outside every `try`. A client's copy of that is a copy that diverges the first
  time we correct ours.

  **`./cli` is a new host-internal subpath.** Declared by the `exports` map and carried by
  no published barrel (D-160.14), so `node` and `tsc` resolve it for a host and a
  composition root while a module reaching it is answered `host-internal-subpath` by
  `check:platform-surface`. The reason is `./composition`'s own, one surface over: this is
  the code that decides which command runs and whether the module that declared it is
  present at all, so a module that could name it could enumerate its siblings' operator
  commands and invoke one. A module declares its commands in its own `manifest.ts` and
  receives a `ModuleContext`; that is the whole of the surface it is entitled to.

  ```ts
  import {
    collectModuleCommands,
    findModuleCommand,
    formatCommandList,
    helpFor,
    runModuleCommand,
    InvalidCommandDeclarationError,
    UnknownCommandError,
    type CommandDeclaringEntry,
    type DeclaredCommand,
    type RunModuleCommandOptions,
  } from '@endora-commerce/platform/cli';
  ```

  **Nothing is removed and no signature changes.** `runModuleCommand` still takes the
  resolved manifest entries and the composition's own `contextFor`, so a host that already
  holds a `ComposeAppHandle` passes exactly what it passed before. What a host still writes
  itself is the **process**: reading `process.argv`, composing, opening one system scope over
  the composed container, disposing it, and turning the answer into an exit code. That is
  this repository's `backend/src/cli.ts` and an instance's own, because every one of those
  is a fact about a deployment's entry point rather than about the platform.

  **It is not the `module:*` path and must not become one.** Those five operate _on_ the
  platform, compose nothing (D-157.2/.4), and keep their own entry points over
  `@endora-commerce/platform/lifecycle`'s `commands/<verb>.ts`.

  `@endora-commerce/cli` takes a patch: `HOST_INTERNAL_SUBPATHS` gains `cli` with the reason
  it is not public API, which is what makes the estate's checks and
  `published-surface.test.ts` answer for the new subpath in both directions.

- 40e6e96: `./db` — the ORM configuration, the migration ordering and the bootstrap, plus the
  platform's own twelve migrations on `./migrations`.

  Everything between a committed registry and an open `MikroORM` is the platform's now
  (`specs/110-instance-repository/` T116, FR-013): a client's schema is not a client's to
  edit, and the code that decides which entity classes the ORM registers and which
  migrations run at all was in the application it now composes.

  **`./db` is a new host-internal subpath.** Declared by the `exports` map and carried by no
  published barrel (D-160.14), so `node` and `tsc` resolve it for a host and
  `check:platform-surface` answers a module's reach into it with `host-internal-subpath`. It
  carries `PluralizingNamingStrategy` / `pluralize` / `toSnakeCase`; `orderMigrations`,
  `historicalBaselineOrder`, `findModuleCycles`, `BASELINE_THROUGH`, `MigrationOrderError`
  and the ordering types; `configuredEntitiesFrom`; `configuredMigrationsFrom`,
  `migrationOwnershipOf`, `committedMigrationOwnership`, `committedModuleDependencies`,
  `discoverConfiguredMigrations` and `CORE_MODULE_ID`; `mikroOrmConfigFrom`;
  `createOrmBootstrap`; and `runMigrationCommand`.

  **Nothing on it reads a generated artefact.** The committed migration registry, the
  committed entity registry and the generated manifest index are facts about one
  repository's tree, so they arrive as parameters. For a host that used to call the
  application's own functions, the calls are:

  ```ts
  // before — the application's src/db/, which imported the registries itself
  const migrations = await configuredMigrations();
  const ownership = coreMigrationOwnership();
  const graph = coreModuleDependencies();
  const entities = await configuredEntities();
  const config = await mikroOrmConfig();

  // after — the same computations, over registries the host supplies
  import {
    committedMigrationOwnership,
    committedModuleDependencies,
    configuredEntitiesFrom,
    createOrmBootstrap,
    discoverConfiguredMigrations,
    mikroOrmConfigFrom,
  } from '@endora-commerce/platform/db';

  const sources = { coreEntries: MIGRATION_REGISTRY, manifests: DISCOVERED_MANIFESTS };
  const migrations = await discoverConfiguredMigrations(sources);
  const ownership = committedMigrationOwnership(sources);
  const graph = committedModuleDependencies(DISCOVERED_MANIFESTS);
  const entities = await configuredEntitiesFrom({ coreEntities: ALL_ENTITIES });
  const config = mikroOrmConfigFrom({ entities, migrations });
  const { initOrm, getOrm, closeOrm } = createOrmBootstrap(async () => config);
  ```

  `configuredMigrationsFrom` and `migrationOwnershipOf` keep their names and signatures.

  **`./migrations` now publishes the twelve core migration classes** beside
  `BASELINE_MIGRATIONS`. They moved unchanged — no rename, no consolidation, no re-stamping
  (R7.5) — because `mikro_orm_migrations` persists the class name, so a rename would make
  every migrated database see the migration as pending. There is no `migrations` array on
  that subpath, unlike a module package's: nothing discovers the platform, and an array here
  would be a claim nothing reads.

  **Two removals from `./lifecycle`.** `moduleDependencyCycles`,
  `sortComponentsTopologically` and `stronglyConnectedComponents` left it, and so did the
  `MigrationOwnership` type: their one consumer outside the platform was the ordering code,
  which is inside it now. A consumer that named them there takes the graph walk from
  `ModuleDepGraph` and `MigrationOwnership` from `./db`.

  **`@mikro-orm/migrations` is a new peer dependency**, on the same reasoning as
  `@mikro-orm/core`: the configuration registers the `Migrator` extension and the twelve
  migrations extend `Migration`, and a second copy of the package is a second `Migration`
  base class.

  The `@endora-commerce/cli` bump is `lib/platform-surface`'s `HOST_INTERNAL_SUBPATHS`
  gaining its `db` entry, with the reason that entry is required to carry.

- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [4eeb5cd]
- Updated dependencies [9eb0cb6]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [089d2d4]
- Updated dependencies [e83be80]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [5ba2e97]
- Updated dependencies [0ab2044]
  - @endora-commerce/contracts@0.8.0

## 0.7.0

### Major Changes

- 08d22de: The admin layout answers for an application that has no module surfaces left.

  `AdminSurfaceLayout.moduleRoot` is now `string | null`. It is `null` when no directory under
  the admin source root holds a child named after a registered module — the state
  `specs/091-module-owned-admin-surfaces/` reaches once every module's admin screens live in
  that module's own package. **Zero module roots is a measurement, not a failure**; two is still
  `AdminLayoutUnresolvableError`, because picking one narrows every walk to it without saying so.
  - `findAdminModuleRoot(sourceRoot, registered)` returns `string | null` instead of `string`,
    and no longer throws for zero. **A consumer that assumed a non-null return does not
    compile**; the answer at every call site is the same trivial one, because nothing is under a
    directory that does not exist. Old: `const root = findAdminModuleRoot(src, ids); walk(root)`.
    New: `const root = findAdminModuleRoot(src, ids); if (root !== null) walk(root);`
  - `AdminSurfaceLayout.directories` and `AdminSurfaceLayout.moduleOfDirectory` and
    `AdminSurfaceLayout.componentDirectories` are empty when `moduleRoot` is `null`. Each is a
    measurement on the same terms.
  - **New: `adminRegistryPathOf(members, readText?)`** — the generated admin contribution
    registry's absolute path, or `null` for a workspace with no admin application. It needs the
    alias member and its target and nothing else, so a caller gating a population floor on that
    artefact's presence cannot have the gate go true for an unrelated reason.
    `AdminSurfaceLayout.generatedRegistryFile` is built from it, so there is one derivation with
    two entry points.
  - **New: `ModuleTreeLayout.adminSurfacesRefusal()`** — the `AdminLayoutUnresolvableError`
    message that produced `adminSurfaces()`'s `null`, memoised on the same call and non-null
    exactly when the layout is `null`. `adminSurfaces()` collapsed four distinct causes into one
    bare `null` and every caller printed a sentence of its own choosing; measured, a tree that
    refused on the module root had both of its callers report the alias, which sends a reader to
    repair a file that is correct. A consumer printing an admin refusal should print this string.

### Minor Changes

- e3eb042: `lib/admin-surfaces` names the admin application as an owner, and names the three
  registries the layout is read from.

  Three additions, all of them so that a consumer can exclude or attribute without spelling a
  path twice:
  - **`ADMIN_HOST_OWNER`** — the owner id of the admin application itself, `'host'`. It was a
    literal in `backend/scripts/ledgers/admin-registrations.ts`, which is deleted when the
    last module's registrations move out of `App.tsx`; the boundary ledger that now uses the
    same id outlives it, so the spelling moved here and that ledger re-exports it under the
    name its own consumers already use.
  - **`ADMIN_REGISTRY_ARTEFACT`** — `'modules.generated.ts'`, the generated contribution
    registry's filename. `generate-composer.ts` renders it under the alias member's source
    root and now derives the path from this constant, so a reader that has to exempt the
    artefact and the writer that produces it cannot end up naming different files.
  - **`AdminSurfaceLayout.registryFiles` and `.generatedRegistryFile`** — `App.tsx`,
    `components/AppShell.tsx` and the artefact above, absolute. The first two are the paths
    `resolveAdminSurfaces` already opened to read the route table and the nav; returning them
    is what lets a caller exclude the pair without a second copy of it.

  ```diff
   const layout = resolveAdminSurfaces(members, registered);
  +// The two hand-written registries, as the layout itself names them.
  +for (const file of layout.registryFiles) skip(file);
  ```

  Both new fields are required on `AdminSurfaceLayout`, so a caller that **constructs** one
  by hand — a test fixture, not a consumer of `resolveAdminSurfaces` — has to add them.

- 7140eed: `adminUiPackages` / `declaresAdminUi`: a workspace member may now declare
  `endora: { type: 'admin-ui' }`, the third value of that block beside
  `'platform'` and `'module'`, and `@endora-commerce/cli/lib/workspace-packages.js`
  exports the two functions that read it.

  `@endora-commerce/admin-kit` declares it. Nothing about what the kit publishes
  changes; the declaration is what puts its sources into two static checks'
  populations — `i18n:hardcoded`'s walk, which found the kit by name until now,
  and `check:admin-zones`' third `foreign-module-id` population, which found it
  not at all. A second admin-ui package (feature 091 P5b's
  `@endora-commerce/page-builder-admin`) is judged from its first commit by
  declaring the same block, with no edit to either check.

  The declaration only ever _adds_ obligations, which is what distinguishes it
  from the self-certified exemption D-171 refused: forgetting it is a hard-coded
  string that goes unread and a `HARDCODED_STRINGS_BASELINE` entry that reports
  itself drained in the same run.

- 2a97fca: `ESTATE` gains `check:test-ownership`, feature 106's ownership instrument
  (`specs/106-module-owned-tests/contracts/module-test-ownership.md`).

  For a consumer of this package the change is one new member of the exported
  `ESTATE` array, so `ESTATE.length` moves and anything iterating it reports one
  more rule. Its verdict is `scope: 'package'` with `host: pending(…)`: the rule's
  subject is one module package's test tree, which is exactly the question a
  package asks about itself, and what a lone package cannot supply is the
  _application's_ own `backend/test/**` — `misplaced-test`'s whole population.
  That signal is declared in the entry's `partial` list rather than dropped, so
  `endora check` will report it as unevaluated with a reason instead of leaving it
  silently absent.

  No exported type changes and no existing entry moves.

- ce5be77: Add `@endora-commerce/cli/lib/emitted-freshness.js`: "is the artefact this run read still the one
  its source says it is?"

  A package resolves through its own `exports` map at its build output, so a conformance check that
  imports a module's manifest by bare specifier reads `dist/manifest.js` and never opens
  `src/manifest.ts` — an author who edits the source and runs the check is answered about the previous
  build, in green. The new module derives, from a package's own `pnpm-workspace.yaml` membership,
  `exports` map and `tsconfig.build.json`, which file a run actually read and whether its source has
  outrun it.

  New exports: `emittingPackages`, `checkEmittedFreshness`, `freshnessRefusal`,
  `refuseStaleEmittedArtefacts`, `readArtefactOf`, `rootExportOf`, `sourceOfEmitted`, `originOf`,
  `packageHolding`, `nodeFreshnessFs`, and the types `EmittingPackage`, `FreshnessFs`,
  `FreshnessInput`, `FreshnessResult`, `FreshnessFinding`, `FreshnessFindingKind`, `ArtefactOrigin`.

  A consumer that wants the refusal calls `refuseStaleEmittedArtefacts(prefix, result, displayOf)`,
  which prints and exits **2** — the input could not be read, which is neither "clean" nor "found
  something".

- 76c541d: `@endora-commerce/cli` is published, and its `endora` binary works when it is installed rather than only when it is developed.

  Under D-208 this is the first package a client installs: somebody installs the CLI and, by running commands, builds their own Endora Commerce. It carried `"private": true`, so `changeset publish` filtered it out before it did anything. It now declares `repository`, `publishConfig.access` and no `private`, which is what the three packages published before it declare. It carries no `license`: D-203 defers that decision to the merge request that makes a package public **on npmjs**, and every package published so far carries none.

  **The binary was silent from an install, and that is the substantive fix.** `endora --help` printed nothing and exited 0 for every consumer who installed this package — measured on a packed tarball in a scratch directory. A package manager links the `bin` rather than executing the file in place (pnpm's shim execs a path through the `node_modules/@endora-commerce/cli` symlink into its content-addressed store; npm links the entry itself), so `process.argv[1]` names the link, while Node's ESM loader resolves a module URL to its real location before evaluating it. Comparing the two as written is false for every install and true only in the checkout that developed it. The entry guard now compares realpaths, and the negative direction is asserted too, so `import { runNewModule }` still runs no program as a side effect.

  **What this build's three commands do outside a checkout of the platform repository**, because installability and checkout-independence are two different properties and only the first is delivered here:
  - `endora check` **works**. It reads the module package it is pointed at and nothing above it — the `endora` block, the `exports` map and the sources those subpaths reach — so a module author outside this repository can be held to the platform's static-check estate. This is the command the publication is for.
  - `endora new module` and `endora new storefront` **refuse, at exit 2, naming what is missing**. The first derives the package manifest by running the platform's own manifest generator, which reads the workspace file for the npm scope, an application's manifest for the peer ranges and the root manifest for `engines.node`; the second copies the reference storefront out of the checkout and asks `git ls-files` what that application is. Neither invents those inputs. Making them work outside a checkout is `specs/110-instance-repository/`'s subject, not this change's.

- 3521978: `@endora-commerce/cli` now owns the shared library the static-check estate is built on, and
  publishes it on a `./lib/*.js` subpath.

  Fifteen modules moved out of the application's `backend/scripts/lib/` into this package's
  `src/lib/`, unchanged: `admin-surfaces`, `emitted-exports`, `module-package-subpaths`,
  `module-packages`, `module-population`, `module-roots`, `nested-checkouts`, `platform-root`,
  `platform-surface`, `read-size`, `repeating-timers`, `source-text`, `specifiers`,
  `switchable-modules` and `workspace-packages`. Every exported symbol keeps its name and its
  signature; a consumer writes

  ```ts
  import { requireModuleLayout } from '@endora-commerce/cli/lib/module-roots.js';
  ```

  `typescript` moves from `devDependencies` to `dependencies`: the relocated analyses read
  literal AST nodes, the specifier survives into the emitted declarations, and a devDependency
  is not installed for a consumer (D-181).

  Four modules stay in the application, each because it reads something the application owns and
  this package cannot: `sql-tables` and `package-declarations` reach `backend/src`'s naming
  strategy, installed-package enumerator and tenant-scope registry; `runtime-assets` and
  `module-package-manifest` reach the repository root's `scripts/lib/runtime-assets.mjs`, which
  is plain JavaScript at the root because 66 module package builds run it under bare `node`.
  They move when the host facts descriptor lands.

- e1465e0: Added `isNextApplication` to `@endora-commerce/cli/lib/workspace-packages.js`.

  _"Which workspace member is the reference storefront?"_ had one answer and one caller —
  `new-storefront/reference.ts`, which resolves the application it copies. It now has two:
  `check-release-intent.ts` derives the publication set from that same application's dependency
  closure, so the packages this repository may publish are what a storefront actually resolves and
  are written down nowhere.

  The predicate is unchanged — a member declaring `next` as a dependency **and** a `build` script
  that runs it — and it moves rather than being copied, because two implementations of it are two
  answers waiting to disagree about which application they mean.

- 239d29a: `endora new module` emits a module's admin layer, behind a new `--admin <navSection>` flag.

  Feature 091 Phase 2 made a module's admin screens arrive by the module existing: the generated
  registry `admin/src/modules.generated.ts` imports every module package's `./admin` layer, and
  `App.tsx` and `AppShell.tsx` render `[...host, ...registry]`. The mechanism landed with one
  converted module and no way to author a second without hand-writing the layer. This is that way.

  With `--admin catalog` (or any member of `AdminNavSectionNameSchema`) the command additionally
  writes:
  - `src/admin/index.ts` — the `AdminContributions` object and **nothing else**, so a consumer
    reaching into another module's `./admin` stays a counted boundary reach. One route whose
    `component` is a `() => import('./pages/…')` factory, and one sidebar entry, both carrying the
    permission code the module's own admin route enforces.
  - `src/admin/pages/<Pascal>Page.tsx` — a screen that reads the module's own
    `GET /api/v1/admin/<route>` through `@endora-commerce/admin-kit/lib`'s `apiClient` and renders
    it with `@endora-commerce/admin-kit/ui`. Every specifier is bare: `@/…` resolves for nothing an
    installed package runs under, and the environment is never read — a screen that has to build a
    URL itself takes the published `apiBaseUrl` instead of acquiring `vite/client` types.
  - `tsconfig.ui.json` — the layer's own emit configuration, sharing `rootDir`/`outDir` with the
    backend build and **replacing** the inherited `exclude` rather than extending it, which is
    otherwise `TS18003` over the one directory it compiles.
  - `test/unit/admin-contributions.test.ts`, and the `nav.*` / `admin.*` keys in both bundles.

  The flag is opt-in and takes the sidebar section as its value: a module with no admin surface is
  a real case, and where a screen belongs in an operator's sidebar is the one judgement the tool
  cannot default. It refuses a section outside the published set, and refuses without a
  `--permission` — there would be no code to gate the emitted screen with.

  `package.json` is still written by the platform's manifest generator and by nothing else: the
  `"./admin"` subpath, the second `tsc` invocation and the React peer set are all derived from the
  sources the command wrote.

- 4db867c: **`@endora-commerce/platform` gains a sixth subpath, `./composition`, and it is not public API** (D-160.14; `specs/080-f4-real-scope/contracts/host-package.md` §2.7).

  It carries the 27 composition symbols a composition root needs and no published barrel carries — `buildServer`, `composeModules`, `createRootContainer`, `registerOrm`, `registerValues`, `createRegistrationOwnership`, `registerRequestScopeHook`, `platformLogger`, `registryCache`, `publishStateChanged`, `activationDeclarationsFrom`, `requiredModulesFrom`, `composeSettingsKernel`, `ManifestReconciler`, `composeSalesChannelsKernel`, `DefaultChannelReconciler`, `createRequestLanguageResolver`, `AuditLogService`, `forkScopedEm`, `resolveTenantContext`, `systemTenantContext`, and the types `ModulePlugin`, `ApiInterceptorRegistry`, `KernelContainer`, `DecorationRecord`, `SettingsKernel`, `SalesChannelsKernel`.

  **Nothing became public API.** `./kernel`, `./http`, `./tenancy`, `./commands` and `./events` are unchanged. **No module may name `./composition`** — production source or test alike; a module's server-bound test composes through the test kit's `composeTestServer`, never through `composeModules`. A symbol graduates to a public barrel in the merge request that first gives it a module-package production consumer.

  `@endora-commerce/cli` learns the rule: `resolveHostSpecifier` answers a third way — `host-internal-subpath`, a subpath the host's `exports` map declares and no barrel carries — and `check:platform-surface` reports a module's reach into one as a finding of its own kind. `HostPackage` gains a required `declaredSubpaths` field, read off the host manifest's own `exports` map; a consumer constructing a `HostPackage` by hand must supply it.

- 7e71642: Added the deployment divergence report's shape, and gave `decorationOrder` a supply.

  **`@endora-commerce/contracts`** exports `DivergenceReport`, `DivergenceEntry`,
  `DivergenceKind`, `DivergenceDetail`, `DivergenceBoundary` and `DivergenceKey` — the shape of
  the committed record of how one deployment's tree differs from core. Nine kinds, one per seam a
  deployment can use, each entry naming what was changed, the module that changed it, the module
  that owns what was changed, the rung of the customisation ladder it sits on, and the
  deployment's own sentence.

  Two fields are nullable on purpose and a consumer has to handle both. `entry.rung` is `null`
  for `registration`, `worker` and `omission`: the ladder ranks ways of changing what _core_ does,
  and those three are a module contributing its own surface or a declaration. `detail.depth` is
  `null` on every `decoration` in a committed report, because depth is a fact about a composition
  rather than about a tree — the runtime half of the report fills it in.

  **`@endora-commerce/platform`**: `ComposeModulesOptions.decorationOrder` is read by both of
  this repository's composition roots for the first time. Nothing about the field's type or its
  semantics changed — it is still _checked, never applied_ — but a composition that passes it now
  gets the assertion it always described, and `AmbiguousDecorationError`'s message changes with
  it: it names the deployment's own declaration file and the field, and suggests the order
  composition would apply, instead of telling its reader that there is no way to declare one.

  `ForeignDecorationError`, `PackageDecorationNotOfferedError` and `DuplicateRegistrationError`
  each gained the rung they refused and the nearest lower rung that works, by mechanism. **If you
  assert on any of these four messages, they have moved.** `error.name` and the constructor
  arguments are unchanged.

  **`@endora-commerce/cli`**: one estate row, `check:divergence`, classified `repository-only` —
  a rule's subject there is a deployment, and a module package is not one.

- fe10845: New package: `@endora-commerce/cli`, one binary named `endora`, with its first command — `endora new module`.

  `endora new module <id> --name <text> --description <text> [options]` writes a module package that the platform composes, that the operator can switch off, that is discoverable in the command palette, and that type-checks and passes the platform's static-check estate with no hand edits. The layers are opt-in — `--entities`, `--ports`, `--worker`, `--subscriber` — and each one decides which of the platform's required checklists the emitted module has to satisfy, so the compliant shape is the default rather than something an author reconstructs from four checklists and 66 examples.

  It does **not** author the package's `package.json`. That file is derived from the sources — `exports` from which layers exist, `peerDependencies` from the bare specifiers the sources actually import, the ranges from the application that composes the modules — and it has an author already: the platform's manifest generator. The command writes the sources and then invokes that generator, so the two cannot disagree.

  Programmatic surface, for a caller that wants the scaffold without the argv layer: `runNewModule`, `buildScaffoldSpec`, `emitModuleFiles`, and the derivations around them (`npmNameFor`, `migrationStampFor`, `pascalOf`, …).

  `endora check` is not in this build and the program says so by name rather than pretending to run.

- 32cc6e4: A module can declare where its documentation lives, and the tooling can find it.

  `@endora-commerce/contracts` gains `ModuleDocsManifestSchema`,
  `ModuleDocsDeclarationSchema` and an optional `docs` field on `ModuleManifestSchema`.
  Its shape is `i18n`'s and it is located the same way — a directory at the **package
  root**, in the package's `files` list, with **no `exports` subpath**, found by joining
  `docs.dir` to `dirname(manifestPath)`. The anchor is the platform's, so nothing in a
  module names a package, a repository root or a build directory in order to find its own
  pages.

  ```ts
  export const manifest = defineModuleManifest({
    id: 'inpost',
    i18n: { bundlesDir: 'i18n' },
    docs: { dir: 'docs' }, // ships pages
    // docs: false,          // ships none, deliberately
  });
  ```

  **`false` and absent are not the same state**, and consumers must not collapse them:
  absent is a module nobody has decided about, `false` is a decision. A universal
  obligation over a population where some members legitimately owe nothing is repaired by
  empty files whose only effect is to make a check pass, which is why the decision has a
  spelling of its own.

  `@endora-commerce/cli` gains `lib/module-docs.js`: `resolveDocsLayout` (the Docusaurus
  site, from the workspace member declaring a configuration), `collectDocPages`,
  `parseFrontMatter`, `attributeDocs` and `moduleOfSlug`. It is the one derivation behind
  both the generated documentation navigation and the check that refuses its population
  defects — a second derivation of one population is two answers waiting to disagree, which
  is the state it replaces: three hand-maintained lists described the modules this platform
  composes and all three disagreed with it and with each other.

  No existing symbol changed, and a manifest that declares no `docs` is unaffected.

- c17fb1f: `endora check` runs eight more of the estate's rules against one module package,
  and ten more analyses now have one implementation and two hosts.

  **New on `@endora-commerce/cli/rules/*`** — each is the same function
  `backend/scripts/check-<name>.ts` calls, relocated rather than copied:
  `action-route-permissions`, `channel-resolution`, `default-language-prose`,
  `diacritic-folds`, `entry-scope`, `kernel-boundary`, `platform-surface`,
  `port-shape`, `singleton-identity`, `transaction-context`. Three shared readers
  move with them: `lib/sql-tables.js`, `lib/ui-layer.js` and a new
  `lib/port-registrations.js` (the container-registration and port-resolution
  readers, extracted from `check-port-dependencies.ts`).

  **Eight of them reach a package verdict.** `endora check` now evaluates
  `channel:resolution`, `check:default-language-prose`, `check:diacritic-folds`,
  `check:entry-scope`, `check:kernel-boundary`, `check:platform-surface`,
  `check:port-shape` and `check:transaction-context` over a package's own declared
  layers, taking `pending` from twenty-two to fourteen.

  **Breaking, for a consumer that called these analyses directly.** A ledger is a
  statement about one tree's debt and does not travel, so it is an argument now
  rather than a value the analysis reads:
  - `checkTransactionContext(input, ledger)` — the second argument is required.
  - `checkDiacriticFolds(files, ledger, slugLedger, roots?)` — the two ledgers are
    required; `roots` defaults to this repository's population roots.
  - `checkSingletonIdentity(input, allowed)` — required.
  - `checkPlatformSurface(input, ledger)` — required.
  - `analyse(input, ledger)` and `checkActionRoutePermissions(input, ledger)` —
    required.
  - `violationsOf(sites, allowed)` and `staleAllowances(sites, allowed)` from
    `rules/entry-scope.js` — the second argument is required.
  - `declaredTableNames(source, file, tableNameOf)` from `lib/sql-tables.js` takes
    the entity-class → table-name convention as a **required** parameter. The
    convention is the platform's own naming strategy, which lives in the
    application's runtime sources and cannot be reached from this package; writing
    a copy of the pluralizer here would make two authors of one convention.
  - `isScannablePath(path, roots?)` from `rules/diacritic-folds.js` takes the
    population roots, so a package can supply its own.

  `checkPortShape` gains four optional inputs — `platformOwnedNames`,
  `hostRegisteredPorts` and the two ledgers — and reads none of them from a
  constant of its own.

- 9dfb028: Add `endora check` — the platform's static-check estate evaluated against one module package.

  New on the `./checks` subpath: `runCheck(options)`, `ESTATE`, `PACKAGE_HOSTS`, `pendingEntries()`,
  `resolvePackageLayout(dir)` and the `RunReport` / `RuleResult` / `EstateEntry` shapes. New on
  `./rules/*.js`: the five relocated analyses this build hosts — `nul-bytes`, `bundle-pairing`,
  `container-imports`, `subscribe-seam` and `command-coverage`. Each is the **same function**
  `backend/scripts/check-<name>.ts` calls; a rule has one implementation and two hosts, and a
  consumer that wants a rule's analysis should import it from `./rules/<name>.js` rather than
  re-deriving its population.

  ```
  cd path/to/my-module-package
  endora check                # every rule, one verdict each
  endora check --list-rules   # the estate's ids
  endora check --as-platform  # acknowledged findings read as findings
  ```

  `endora check` exits **0** only when the whole estate was evaluated and found nothing, **1** when
  it was completely evaluated and there are findings, and **2** when the picture is incomplete —
  which in this build is every package, because twenty-one rules have no package-scope host yet and
  each says so with the phase that lands it. `findings=<n>` is printed on the arithmetic line
  whatever the exit code is.

  Two behaviours a consumer should know about. A rule is `not-applicable` only when the package's
  own `package.json` or manifest declares no subject for it, and the report names the declaration it
  looked for; a **declared** layer with no source is a short walk and exits 2. And a package may
  declare `endora.checkLedger` — a keyed, reasoned, two-way file of acknowledged findings which
  suppresses the author's exit code and never `--as-platform`'s.

  One breaking change to an existing export: `isMigratedModulePath(relPath, migrated)`'s second
  argument is now required. It defaulted to this repository's rollout ledger, which is a fact about
  these modules and has moved to `backend/scripts/check-command-coverage.ts` with its host.

- d1c2016: `endora new storefront` learns about a registry, and declares which package
  manager the scaffold is installed with.

  **`--registry <url>`** writes an `.npmrc` into the scaffolded storefront naming
  that endpoint for the scopes the storefront actually installs, and declares the
  credential for the endpoint **and for its host**:

  ```
  @endora-commerce:registry=https://<host>/api/v4/packages/npm/
  //<host>/api/v4/packages/npm/:_authToken=${ENDORA_NPM_TOKEN}
  //<host>/:_authToken=${ENDORA_NPM_TOKEN}
  ```

  The second line is not belt and braces. A registry serves the **packument** on
  the endpoint and chooses for itself where the `dist.tarball` inside it lives:
  GitLab answers an instance- or group-level endpoint with a tarball on the
  **owning project's** path, whose project id varies per package and is unknown
  when the file is written. With the endpoint line alone the metadata fetch is
  authenticated, that one tarball fetch is not, and the registry answers an absent
  credential with `404` — so an install fails with _the package is not there_
  immediately after asking about that same package successfully. A narrower
  prefix works mechanically and was rejected as a derivation: obtaining one means
  assuming a particular server's URL layout, and `--registry` names a registry
  rather than a GitLab. The cost accepted is that the token — a deploy token
  scoped `read_package_registry` — is offered to every request to the host you
  named; a registry serving tarballs from a _different_ host still needs a line of
  its own. A registry at the root of its host gets one line, not two.

  The token is written as an **environment reference and never as a value** — pnpm
  expands `${VAR}` in both the registry and the auth position — so the file holds no
  secret and is committable. A registry URL carrying its own credentials is refused
  rather than copied through, because that is the one shape that would put a secret
  into a client's repository. The trailing slash GitLab's own troubleshooting
  requires is appended; a blank value, a relative URL, a scheme npm cannot fetch
  from and a URL with a query or a fragment are each refused with the reason.

  **Omitting the flag writes no `.npmrc` at all**, and that is the default on
  purpose: it is what a consumer of the public registry holds, so the path the
  command takes without being told anything is the destination rather than the
  rehearsal.

  The scopes are derived from the reference storefront's own `workspace:` ranges —
  the packages that stop resolving the moment the copy leaves the workspace — so a
  checkout that grows a second scope gets a second registry line in the same run,
  and a storefront declaring no scoped workspace dependency is refused rather than
  handed a file that configures nothing.

  **The scaffolded manifest now declares `packageManager`**, taken from the
  storefront's own manifest if it has one and otherwise from the checkout's root. A
  pnpm lockfile records integrity and no registry; an npm lockfile records a
  `resolved` URL per package. So which one a client wrote decides whether moving
  between registries is one edited line or a regenerated lockfile, and that was
  previously left to their habits. A checkout declaring neither is refused rather
  than given an invented version.

  New exports: `TOKEN_VARIABLE`, `normalizeRegistry`, `npmrcContent`, `authKeys`,
  `installedScopes`, `packageManagerFor`, and `PlanOptions`. `StorefrontPlan` gains
  `registry`, the endpoint the copy installs from or `null` for the public one.
  `planStorefront` takes an optional fourth argument; existing three-argument calls
  are unchanged.

  The command's closing "Next steps" text no longer tells its reader to pack
  tarballs and pin them through `pnpm.overrides`. That was honest while nothing
  under `packages/` was published and became wrong the moment something was — and
  it is printed into a copy the client owns outright, which nobody comes back to
  correct.

### Patch Changes

- 48ccbb1: The check estate gains `check:block-names`.

  `ESTATE` is reconciled against `check-inventory.test.ts` in both directions, so the entry
  is what stops the new rule arriving as a silent skip — the thing the manifest exists
  against. It is classified `scope: 'package'`, `tier: 'B'`, `host: pending('Phase 4')`, with
  three `partial` signals whose subjects are a **pair** of manifests or another package's
  renderer map and which a lone module package therefore cannot supply:
  `duplicate-block-name`, `category-presentation-disagreement` and
  `renderer-without-declaration`. Its subject declaration is `blocks` in the module manifest,
  so a package that declares none is reported `not-applicable` with that sentence rather than
  skipped.

- ee02c59: The per-deployment declaration is `divergence`, and it is an object (D-205).

  `ReducedDeploymentDeclarationSchema` and its `ReducedDeploymentDeclaration` type
  are gone. The entry survives as `OmittedModuleSchema` / `OmittedModule`,
  unchanged in substance — a `moduleId` and a 20–800 character `reason` — and it
  now sits inside `DeploymentDivergenceDeclarationSchema`, which is what a
  deployment's `backend/src/apps/<deployment>/divergence.ts` exports as
  `divergence`.

  Before:

  ```ts
  import type { ReducedDeploymentDeclaration } from '@endora-commerce/contracts';

  export const reducedDeployment: ReadonlyArray<ReducedDeploymentDeclaration> = [
    { moduleId: 'blog', reason: '…' },
  ];
  ```

  After:

  ```ts
  import type { DeploymentDivergenceDeclaration } from '@endora-commerce/contracts';

  export const divergence: DeploymentDivergenceDeclaration = {
    omittedModules: [{ moduleId: 'blog', reason: '…' }],
    decorationOrder: {},
    reasons: {},
  };
  ```

  The file is renamed with the export, because _reduced_ encodes a direction two
  of the three new contents do not have: `decorationOrder` declares the wrapping
  order for a registration more than one of a deployment's overlay modules
  decorates, and `reasons` carries one sentence per divergence the platform
  derives, keyed by the derived entry's own key. Both parse today and are read by
  nothing yet — they are supplied and checked by later phases of
  `specs/107-override-report-and-ladder/`.

  Three details a consumer will meet:
  - Every field defaults to empty, so a declaration that leaves one out means
    "none of these" — the reading an absent file already gets.
  - The object is **strict**: a fourth field, or a misspelled one, is refused
    rather than stripped, because a stripped field reads as "this deployment
    declares nothing" for a file whose author wrote a declaration.
  - `@endora-commerce/platform`'s D-101 boot refusal is unchanged in behaviour and
    changed in wording: it names `divergence.ts` and the `omittedModules` inside
    it. `ReducedDeploymentError` keeps its name — all three of its findings are
    about a module set that is genuinely reduced.

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [b2552d5]
- Updated dependencies [cebad9c]
- Updated dependencies [196fbfa]
- Updated dependencies [543151a]
- Updated dependencies [e5ae42c]
- Updated dependencies [f11ccdb]
- Updated dependencies [21dac4f]
- Updated dependencies [43e1968]
- Updated dependencies [a28c796]
- Updated dependencies [727cbf5]
- Updated dependencies [f66359f]
- Updated dependencies [81726cf]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [3c8102e]
- Updated dependencies [dc5c19d]
- Updated dependencies [c53fef3]
- Updated dependencies [c94c52d]
- Updated dependencies [4013a8b]
- Updated dependencies [fc34995]
- Updated dependencies [1050b9a]
- Updated dependencies [32cc6e4]
- Updated dependencies [63be98c]
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
- Updated dependencies [9b2a43e]
- Updated dependencies [c4703f9]
- Updated dependencies [49164fb]
- Updated dependencies [284276b]
- Updated dependencies [d59f846]
- Updated dependencies [566f233]
- Updated dependencies [0ec3f95]
- Updated dependencies [13e12bd]
- Updated dependencies [f2fa9ea]
- Updated dependencies [28c7f22]
- Updated dependencies [30a5475]
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [a47dcc8]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [7f02d62]
- Updated dependencies [bbf9258]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0
