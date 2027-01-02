# @endora-commerce/mod-product-visibility-rules

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 442f3fd: The website-rules page says how many products a rule could not add to its sales channel, most often because
  another product has their URL key there. The list names each product, its key and the other product, and links
  to where the key is changed. A product the administrator may not see is counted but not named. The page says
  when the products were last checked, and "not checked yet" until the first check after the upgrade, which
  runs within the hour (#3495).

  New in the API: `GET /api/v1/admin/product-visibility/website-rules/attachments/:salesChannelId/left-off`
  (`websiteRuleLeftOffQuerySchema`, `websiteRuleLeftOffResponseSchema`; permission `product_visibility:read`), and
  `leftOff` (`{ count, checkedAt }` or `null`) on each entry of `websiteRuleAttachments` in the overview.
  `Migration20261228T081119ProductVisibilityRulesWebsiteRuleLeftOffs` adds the table `website_rule_left_offs` and
  the column `website_rule_attachments.left_offs_checked_at`; neither is filled by the upgrade.

### Patch Changes

- 80431b0: **Breaking.** `orderCommandPort.place`, and the deprecated `orderPlacementPort.placeOrder` that runs it, refuse an administrator who is not impersonating a customer with `403 FORBIDDEN`. A job that acts for an administrator (`withSystemScopeActingFor`) is refused as well, and naming the administrator in `impersonatorAdminUserId` does not lift the refusal. The method places whatever the basket holds and never checked the lines against the administrator's product visibility. Code of your own that places this way moves to `POST /api/v1/admin/orders`, which checks each line, or runs in an impersonation session of the customer. Buyers, API keys and workers under `withSystemScope` place as before (#2389).

  `CartWritePort` now states what its caller owes: a module that writes basket lines for an administrator checks them first with `adminProductVisibilityPort.assertLinesInCategory`. The port itself refuses nobody, as before.

- 26ac744: A website rule leaves a product off its sales channel when another product there has its URL key, and writes a warning to the log with the number of such products and the first few.
- f6be176: In the admin panel the keyboard focus is no longer lost when a control is pressed at the moment its data appears: removing a refused filter from the lists of orders and quote requests, adding a condition to a form's rule, removing the last condition of a website rule, saving a translation with errors, _Use all-channels value_ on the e-mail branding screen, and moving a task to another status.
- f9808e0: A read-only admin role can now read quote requests and is no longer offered controls the server
  refuses (#3238).

  - A new permission, **View quote requests** (`rfqs:read`), opens the quote request list, a quote
    request's page, its history, the pending-quotes tile and quote requests in the global search.
    Every admin `GET` route of the module accepts `rfqs:read` or `rfqs:handle`, except the quote PDF
    and the three that serve only the create screen (`create-defaults`, `party-candidates`,
    `branch-search`), which stay on `rfqs:handle`. A role holding only `rfqs:read` sees no write
    controls on the list or the quote request page; it can choose and apply the shared saved views,
    and cannot save or delete one. The command palette's quote request entry stays on
    `rfqs:handle`. Existing roles made by an operator do not get `rfqs:read` automatically: add it on
    the Roles screen.
  - Product visibility treats `rfqs:read` as it treats `rfqs:handle`: an unmapped role holding
    either sees no products, on the quote's line data too, and the roles overview says so.
    `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS` lists both codes; the single
    `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION` stays as it was.
    The product visibility screens and the module's description now say "views or handles quote
    requests".
  - The CRM, Projects and Tasks panels and links on a quote request read it with `rfqs:read` or
    `rfqs:handle`. Linking a quote request, the pickers that offer one to link, creating an
    opportunity linked to one and adding a task from its panel stay on `rfqs:handle`. The task list's
    filter by a linked record offers and names quote requests with `rfqs:read` or `rfqs:handle`:
    `GET /api/v1/admin/tasks/lookups/records` takes `purpose=link` (the default, as before) or
    `purpose=filter` (`TaskRecordLookupQuerySchema.purpose`).
  - The saved-views control takes an `applyOnly` prop, `false` by default: the views are listed and
    applied, with no Save view or Delete view.
  - A customer's page offers block, unblock, password reset, delete and restore only with
    `customers:manage`, Reset 2FA only with `mfa:reset`, and impersonation only with
    `customers:impersonate`.
  - The Modules screen disables the module switch, with a reason, without
    `platform.modules.activate`, and no longer asks for the dashboard choices without it.
  - A read-only CMS page editor no longer offers section presets, the row bar's layout and
    add-column actions, or a content slider's add and remove slide.
  - The shared e-mail editor pane takes a `readOnly` prop, `false` by default. The transactional
    e-mail, block and template editors open it read-only, with a notice, for an operator without
    `transactional_emails:write`: no block palette, drag and drop, field edits, row layout actions,
    templates, Clear canvas, nor undo and redo shortcuts.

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

- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [611d440]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [5beb1b7]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
- Updated dependencies [1a235b2]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [33cb9fd]
- Updated dependencies [acce14b]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [d6d518d]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [d8eb5d2]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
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
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [68482aa]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
- Updated dependencies [2515c60]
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
- Updated dependencies [20afdcc]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [0f01448]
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
- Updated dependencies [32ea4ec]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [88e2273]
- Updated dependencies [d9337f5]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [25bd7b2]
- Updated dependencies [ef69b26]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [7a8df9d]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [b8adcac]
- Updated dependencies [3e7d693]
- Updated dependencies [fc43ef6]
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
- Updated dependencies [7069578]
- Updated dependencies [e72f6ed]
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
- Updated dependencies [bfbcb1f]
- Updated dependencies [94684fb]
- Updated dependencies [6356ab7]
- Updated dependencies [760094a]
- Updated dependencies [343da23]
- Updated dependencies [fe32fc9]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [c99c368]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [5dcdbf8]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [a948973]
- Updated dependencies [b617ea2]
- Updated dependencies [b29438e]
- Updated dependencies [38a4e8b]
- Updated dependencies [71d789a]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/admin-kit@0.118.0
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0

## 0.117.0

### Patch Changes

- Updated dependencies [52ff837]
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
- Updated dependencies [334a426]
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
- Updated dependencies [f4367cd]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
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
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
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
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` gains its Admin UI (`specs/202-product-visibility-rules/`): an `./admin` layer with the configuration screen at `/product-visibility` (visibility categories, the price book designated for each currency's catalogue price, each admin role's mapping — read-only without `product_visibility:manage` or for a caller who is not unrestricted) and the website rules screen at `/product-visibility/website-rules` (product rules; attaching a rule to a sales channel through a preview the administrator confirms; detaching), a sidebar entry under _Access_, and a second palette action `open-website-rules`. The module's description on `/platform/modules` now says that switching it on applies at once to unmapped quote-handling roles and that switching it off lifts every product restriction. `@endora-commerce/contracts` adds two read-only zones, `admin_users.roles.list.columns` and `admin_users.roles.editor.aside` (props `AdminRoleZoneProps { roleId }`), which `@endora-commerce/mod-admin-users`' role screen now mounts; the visibility module contributes each role's effect to both. `@endora-commerce/mod-catalog`'s product list shows a banner when the list answer carries `visibility` (a restricted role's category, or that a role with no category sees no products); with the module off the field is absent and nothing changes.

  `@endora-commerce/mod-admin-users` refuses the start of an impersonation to an administrator whose product visibility is restricted — their role is mapped to a visibility category, or fail-closed (`specs/202-product-visibility-rules/` FR-099, FR-100): `403 FORBIDDEN` with `details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' }`, asked after the caller's own checks and before any customer is looked up, naming no category. With `product_visibility_rules` absent, disabled or switched off nobody is refused. Sessions already running are not ended. `GET /api/v1/admin/me` answers `productVisibilityRestricted: true` for such an administrator and leaves the field out otherwise, so an Admin UI can disable the actions the server refuses; a failure to read it omits the field and never blocks sign-in.

  For implementers and compositions:

  - `ImpersonationPort` in `@endora-commerce/contracts` gains `assertMayStart({ adminUserId }): Promise<void>` — the same refusal alone, for a route that looks the target up itself. An implementation of the port outside `admin_users` must add it.
  - `ImpersonationService`'s constructor takes two new required parameters after `auditLog`: before, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog)`; now, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog, restriction, log)`, where `restriction` is an `AdminProductVisibilityRestriction` (`{ isRestricted(adminUserId): Promise<boolean> }`) and `log` the module logger. It also gains `assertMayStart(adminUserId)`.
  - `AdminModuleOptions` gains the required `productVisibilityRestriction: AdminProductVisibilityRestriction`. The module's own composition answers it from `adminProductVisibilityPort` through `createDegradingAdminProductVisibility` and `isRestrictedAdmin`; a composition that builds the module itself passes the same, never a constant.
  - `adminMeResponseSchema` in `@endora-commerce/contracts` gains `productVisibilityRestricted: z.literal(true).optional()`.

  For the product visibility rules (`product-visibility-rules`), `@endora-commerce/mod-orders`' **Create order** and `@endora-commerce/mod-quote-requests`' **Create quote request** and quote **Modify** show a line refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: the server's sentence once (the order preview's polite status region, or the alert beside the actions, which drops it once no marked line would still be sent; any other refusal stays), and under each line the refusal names "Outside your visibility category. Remove this line to continue." (pl "Poza Twoją kategorią widoczności. Usuń pozycję, aby kontynuować.", `visibility.line.outside`) with an icon, tied to the line's field (`aria-invalid`, `aria-describedby`). After a refused save the focus moves to the first marked line, scrolled clear of the sticky action bar; a refused order preview moves nothing. Save and Create stay disabled while a marked line remains on the form, with the always-visible reason "Remove the marked lines to continue." (pl "Usuń oznaczone pozycje, aby kontynuować.", `visibility.refused.hint` in both modules) as the bar's note describing the button; **Modify**'s save cannot be started from elsewhere (the leave dialog) either. Removing the line (or, in **Modify**, choosing another product or setting its quantity to 0, which leaves it out of the request) lifts the mark; on **Create order** the next preview decides. The order preview's message — its failure or a refusal — is now said in a `role="status"` region mounted from the first render instead of an interrupting alert. Nothing else changes for an administrator the server does not refuse.

- f3c2d7c: A saved product rule can be read and its conditions edited (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules` adds `GET /api/v1/admin/product-visibility/product-rules/:id` (`product_visibility:read`; the rule's definition, version as `ETag`, and the sales channels it governs). `POST …/website-rules/previews` now honours `If-Match`: a preview of a rule that changed since the version read answers `409 VERSION_CONFLICT`. The website rules screen opens a saved rule in the rule editor: a rule that governs no channel saves directly; one that governs a channel changes only through a preview of each channel's joining and leaving products, confirmed by the administrator. Choice options show by their label in the admin's language. `@endora-commerce/contracts`: `productRuleAttributesResponseSchema` (new in this release) answers `options` as `Array<{ key, labelDefault, label }>` rather than option keys, and `productRuleDetailSchema` / `ProductRuleDetail` are added.
- f3c2d7c: Order and quote lines are checked against an administrator's visibility category (`specs/202-product-visibility-rules/`). `AdminProductVisibilityPort` in `@endora-commerce/contracts` gains `assertLinesInCategory(scope, lines)`, the one raise site of the new `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (its `details` are `[{ path: 'items.<i>' }]`, one entry per refused line and nothing else), and `noFixedPrice(scope, productIds)`, the read behind the "no fixed price" marker; `createDegradingAdminProductVisibility` answers both and `checkLines` without the port for an absent module or a scope that narrows nothing. `@endora-commerce/mod-orders` refuses such a line on the admin create, preview, reorder and clone-to-quote before anything is written; the buyer's reorder and clone and the API-key order intake are unchanged. `@endora-commerce/mod-quote-requests` refuses it on the operator's create (before the business id is numbered) and on a modify for a new line or a line whose variant changes, through the admin route and `quoteRequestCommandPort` alike, and the share re-checks nothing. `quoteRequestCommandPort` now decides its caller as the first step of every method, before its input is parsed: an administrator — an impersonating one as the real administrator, never as the customer — is checked against their own category; an API key, a worker or another system context acts with the explicit system scope and is not checked; an administrator context with no administrator id fails; and a customer context that is not an impersonating administrator is refused `403 FORBIDDEN` (no `details`) for every method — create on behalf, line changes, approve, cancel, assign, send a document, custom fields — with nothing read or written, whatever the state of `product_visibility_rules`. A caller that used the port from a customer context must move that call to an administrator or system context. Both modules declare `adminProductVisibilityPort` `degrades-without`: with `product_visibility_rules` off nothing is checked. `@endora-commerce/contracts` adds `AdminLineCheckOperator` (`{ kind: 'system' }` or `{ kind: 'admin', adminUserId }`) and `lineCheckScope(shell, operator)`: a line check names the system scope explicitly and never infers it from a missing administrator id. An admin order route, an operator's reorder or clone-to-quote, or a `quoteRequestCommandPort` call made in an administrator's context without an administrator id fails rather than being checked as the system. For a restricted administrator the category refusal (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`) now comes before `404 PRODUCT_NOT_FOUND` and `409 PRODUCT_ARCHIVED` on the operator's quote create and modify and on the admin order create, so a missing, hidden or hidden archived product answers alike; those codes stay for products the administrator may see and for lines already on a quote. `OrderCreationAdminService.create` in `@endora-commerce/mod-orders` now requires `adminUserId: string` (no `null`). A composition that builds the modules' services itself passes the new required `productVisibility` option: `OrdersModuleOptions.productVisibility: OrderLineVisibility` (`commerceModule(options)`) and `QuoteRequestsModuleOptions.productVisibility: QuoteLineVisibility` (`quoteRequestsModule(options)`), each built over the `degrades-without` shell — leaving it out does not turn the check off, it fails to compile. `OrderReorderService.reorder` and `OrderCloneToQuoteService.clone` take a required `lineCheck` option — `{ kind: 'admin', adminUserId }`, `{ kind: 'system' }` or `{ kind: 'buyer' }` — that says whose lines are checked; `operatorAdminUserId` is removed, `notifyCustomer` no longer decides the check, and a clone with `actor: 'operator'` and the buyer's line check is refused.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` publishes `adminProductVisibilityPort` (`AdminProductVisibilityPort` in `@endora-commerce/contracts`, `specs/202-product-visibility-rules/`): `resolveScope(adminUserId)` per request — `unrestricted`, `no_category` or `restricted` to the conditions that can be met now (active currency, catalogue-price flags built for the designation that holds, designation in force) — `systemScope()`, `productPredicate` / `variantPredicate` (a `none` / `sql` / `deny` union; the SQL fragment uses `?` placeholders over the module's own tables and accepts only `"alias"."column"` identifiers), `filterVisible` and the live `checkLines` with `noFixedPrice`. Behind it, per currency, the catalogue-price flags: built whole by generation and swapped only when complete, refreshed per product from `price_lists.catalogue_prices_changed`, by the `product_visibility_rules.flags` queue with a two-minute drift poll on `price_lists`' change watermark and a nightly reconcile. A designation change asks for its currency's rebuild. The admin reads it narrows are each named in their own package's changeset of this release (`mod-catalog`, `mod-inventory`, `mod-price-lists`, `mod-import-export`).
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` serves its configuration API under `/api/v1/admin/product-visibility` (while the module is on; `specs/202-product-visibility-rules/`): `GET /overview` (currencies with their designation and its status, visibility categories, every admin role's effect — `unrestricted`, `mapped_unrestricted`, `mapped`, `unmappable_unrestricted`, `mapping_without_effect`, `sees_no_products` — with the `audit_logs_read` warning), `POST /categories`, `PATCH /categories/:id` and `DELETE /categories/:id` (`If-Match` on the version), `PUT /role-mappings/:roleId` (`{ target: { kind: 'category', categoryId } | { kind: 'unrestricted' } | null }`), `PUT` and `DELETE /designations/:currencyCode` and `GET /designations/:currencyCode/options`. Reads need the new permission `product_visibility:read`; writes need `product_visibility:manage` and a caller who sees every product. `platform_admin` and roles holding `*`, `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` are never mapped. Every write is one audited Command (`product_visibility.category.*`, `product_visibility.role_mapping.set`, `product_visibility.designation.*`). The command palette gains _Product visibility rules_. What a mapping narrows is named in each consuming package's changeset of this release.

  `@endora-commerce/contracts` adds `VISIBILITY_CATEGORY_IN_USE`, `ROLE_NOT_MAPPABLE` and `DESIGNATION_INVALID` to `ERROR_CODES`. `@endora-commerce/mod-audit-logs` labels `product_visibility.*` audit rows from that module's bundle.

  The overview also warns, per role, when a role mapped to a category or fail-closed holds `integrations:manage` or `customers:impersonate`, whose actions its users are refused while restricted — creating an API key and starting an impersonation (`specs/202-product-visibility-rules/` FR-103). `roles[].warnings` takes `integrations_manage` and `customers_impersonate` beside `audit_logs_read`, always in that order; the configuration screen shows each on the role's row in English and Polish. `@endora-commerce/contracts`' `productVisibilityRoleWarningSchema` widens from `['audit_logs_read']` to `['audit_logs_read', 'integrations_manage', 'customers_impersonate']`, and the union is exported as `ProductVisibilityRoleWarning`. A consumer with an exhaustive map or `switch` over the warning must add the two values: before, `{ audit_logs_read: … }`; now, `{ audit_logs_read: …, integrations_manage: …, customers_impersonate: … }`.

- f3c2d7c: New module `@endora-commerce/mod-product-visibility-rules` (`product_visibility_rules`, `specs/202-product-visibility-rules/`): limits which products an administrator role sees by the products' catalogue prices, and lets a sales channel's products follow a named product rule. This release ships its schema (configuration tables and the derived catalogue-price flag and website-rule tables, all platform-global) and its activation control `product_visibility_rules.module_enabled`, which defaults to **off** — installing it changes nothing.

  `@endora-commerce/contracts` exports the module's vocabulary and shapes from `product-visibility.ts` (`AdminProductVisibilityScope`, `VisibilityPredicate`, `AdminProductVisibilityPort`, `ProductRuleGovernancePort`, `ProductRuleDefinitionSchema`, the configuration API request and response schemas, `PRODUCT_VISIBILITY_SETTING_CODES`, `PRODUCT_VISIBILITY_PERMISSIONS`, `PRODUCT_VISIBILITY_ERROR_CODES`) and, from `price-lists.ts`, the catalogue reference price port type `CatalogueReferencePricePort`, `designationStatusSchema` / `DesignationStatus` and the event `price_lists.catalogue_prices_changed` (`CATALOGUE_PRICES_CHANGED_EVENT`, `CataloguePricesChangedEventSchema`). All additions; nothing existing changes.

- f961fae: `@endora-commerce/mod-product-visibility-rules` keeps website-rule membership passes exclusive past an idle-transaction timeout and a lost lock connection (`specs/202-product-visibility-rules/` FR-108). One migration adds `website_rule_pass_epochs`, one row seeded `(1, 0)`. The transaction holding the pass lock switches off its own `idle_in_transaction_session_timeout` (and `transaction_timeout` on PostgreSQL 17+) and shows in `pg_stat_activity` as `application_name = 'product_visibility_rules:website-rule-pass'`. Each pass bumps the epoch after taking the lock, and every membership batch reads it first: a pass whose lock lapsed mid-pass writes nothing more once a newer pass has taken over, logs a `warn` naming the job and both epochs, and is retried (an evaluation at the next poll, a snapshot apply or a reconcile after 15 s), so its work is not lost.

  For operators: no server setting needs changing. A pooler or proxy that ends idle transactions on its own (for example PgBouncer's `idle_transaction_timeout`) and monitoring that kills long idle-in-transaction sessions should exempt that connection or allow the longest pass; if the holder is ended, correctness holds, but the pass's work is repeated. Use a pooler in session or transaction mode, not statement mode.

  For implementers: `WebsiteRuleService.applyPreview(previewId, fence)`, `evaluateMarked(fence)` and `reconcileAll(fence)` take a required `WebsiteRulePassFence`, and `WebsiteRulePassLock.exclusive(work)` hands `work` that fence; `WebsiteRuleWork` follows. `WebsiteRulePassFencedError` is new.

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` registers a `beforeCommit` hook on every catalog status writer (`CATALOG_HOOKABLE_ACTIONS`, `specs/202-product-visibility-rules/`): a product that becomes active again — its global status to active or un-archived, or its channel status (scope level `channel`, never a per-language one) moving to active on a channel a website rule governs — leaves that channel in the same transaction, its admission is deleted and it is marked, so it is back only once the rule re-admits it (FR-092, SC-005). The first channel-status write after the product's admission is exempt and only sets `post_admission_status_seen` (FR-093). While the module is off the hook does not run.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` removes the website-rule attachment and admissions rows of a deleted sales channel through one Command with one audit entry (`specs/202-product-visibility-rules/` FR-070): `product_visibility.website_rule.sweep_deleted_channels`, recorded with no administrator, its `stateBefore` naming the swept channels, their rules and rule versions and the number of admissions removed. The sweep runs on `sales_channels.lifecycle_changed` and at the start of the hourly reconcile, as before; a sweep that removes nothing records nothing. `WebsiteRuleService.sweepDeletedChannels()` now runs on the Command Bus, so a caller needs a tenant context — the lifecycle subscriber and the reconcile worker already open a system scope; a direct caller wraps it in `enterSystemScope`. `@endora-commerce/contracts`: `PRODUCT_VISIBILITY_AUDIT_ACTIONS.WEBSITE_RULE_SWEEP_DELETED_CHANNELS` is added.
- f3c2d7c: The website rule (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules` saves named product rules (`POST|PATCH|DELETE /api/v1/admin/product-visibility/product-rules`; boolean and choice attributes that are neither channel- nor language-scoped, listed by `GET …/attributes`, and catalogue-price conditions) and lets one rule govern a sales channel's product membership. Attaching a rule, or changing an attached rule's definition, goes through a preview (`POST …/website-rules/previews`, polled with `GET …/previews/:id`): a job evaluates it over every product and stores the join / leave snapshot, only its creator can confirm it (`POST …/previews/:id/confirm`) within 15 minutes, and the apply job writes exactly that snapshot through the kernel's membership governor, attributed `website_rule:<ruleId>`. Inactive, archived and deleted products never join. `DELETE …/website-rules/attachments/:salesChannelId` detaches a rule and keeps the membership. The steady state re-evaluates products marked by catalogue events every 30 s, reconciles every governed channel hourly and at the window boundaries of a designated book. New error codes in `@endora-commerce/contracts`: `PRODUCT_RULE_ATTACHED`, `WEBSITE_RULE_PREVIEW_REQUIRED`, `WEBSITE_RULE_PREVIEW_LIMIT`, `WEBSITE_RULE_PREVIEW_STALE`, `CHANNEL_ALREADY_GOVERNED`, and the schemas `productRuleSchema`, `productRuleAttributesResponseSchema`, `websiteRulePreviewCreatedSchema` with `websiteRuleAuditSource`.
- f3c2d7c: The "no fixed price" marker of the product visibility rules (`product-visibility-rules`) reaches the admin API. An administrator restricted to a visibility category sees `noFixedPrice: true` on a product they see only because a "≥ 0" condition of their category is met at price 0 — no condition of the category is met with a price above 0. The field is additive and optional, and it is **absent** for every unrestricted administrator (their answers are unchanged byte for byte), with `product_visibility_rules` off or absent, and in every customer reply.

  - `@endora-commerce/mod-product-visibility-rules`: `adminProductVisibilityPort.noFixedPrice(scope, productIds)` now answers the marked products in one read of the catalogue-price flags at the generations the scope is narrowed by (in-force designations only); it was an empty set. It is empty for every scope that is not restricted, and for a category with no "≥ 0" condition.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/admin/catalog/products` rows and `GET /api/v1/admin/catalog/products/:id` carry `noFixedPrice: true` on a marked product, read once per page. Variant rows, `batch-by-id` and the write answers do not carry it. The detail, like the list, is now sent `Cache-Control: private, no-store`.
  - `@endora-commerce/mod-quote-requests`: every admin answer of the full quote — `GET`, `POST` and `PATCH /api/v1/admin/quote-requests[/:id]`, `PATCH /api/v1/admin/quote-requests/:id/parties`, the share, approve, cancel and assign answers — carries `noFixedPrice: true` on a line whose product (or its variant) is marked for the requesting administrator, read live, whatever the line's agreed price. It never affects `QUOTE_INCOMPLETE` or the share. When the read fails after a write has committed (create, modify, parties change, share, approve, cancel, assign), the write answers the quote without the field instead of an error, and the failure is logged in full at error level; `GET` still fails. `RfqAdminServiceDeps` gains the required `log: PlatformLogger`: a composition that constructs `RfqAdminService` itself must pass one (before: `new RfqAdminService({ …, productVisibility })`; now: `new RfqAdminService({ …, productVisibility, log })`). `quoteRequestsModule(options)` passes `options.log`, or a console logger when it is absent, so the failure is never swallowed. `QuoteLineVisibility` gains `noFixedPriceLines(operator, lines)`; a composition that builds `quoteRequestsModule(options)` with its own `productVisibility` must implement it (one built with `createQuoteLineVisibility` already does). `QuoteRequestAdminCommandDeps.productVisibility` now asks only for `assertLinesInCategory`.
  - `@endora-commerce/contracts`: `quoteRequestItemSchema` gains the optional `noFixedPrice: true` (admin replies only), and `adminProductNoFixedPriceSchema` / `AdminProductNoFixedPrice` describe the field on the admin product row and detail.

  The Admin UI shows the marker. A restricted administrator sees the words "no fixed price" (pl "brak ustalonej ceny", `productBrowser.marker.noFixedPrice` in `@endora-commerce/mod-i18n`) as a neutral outline badge under a marked product in the product picker and the product browser of the quote screens, and on a quote line — **Create quote request** and the quote's overview and **Modify** — while the line has no agreed price above 0; typing a price above 0 hides it. On **Modify** a kept or split line follows its stored agreed price until the operator edits the field (the field opens with the customer's desired price, which is not agreed); an added or switched line follows the typed price. The badge carries a small decorative tag icon and a darker border, so it is not read as the _Inactive_ outline badge. The order create screen never shows it. An unrestricted administrator sees nothing new.

- f3c2d7c: The quick order on behalf of a customer answers for the administrator's visibility category (`product-visibility-rules`). Nothing changes for an unrestricted administrator, for the buyer's own quick order (also when an administrator impersonating the buyer uses it), or while `product_visibility_rules` is absent or off.

  - `@endora-commerce/mod-quick-order`: `POST /api/v1/admin/quick-order/build` checks every line, for both targets, before the customer's basket or a new quote request is asked. When any line is outside the administrator's category, the whole build is refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` and `details: [{ path: 'items.<i>' }]`, and nothing is written. A line naming a product or variant that does not exist is refused the same way for a restricted administrator. `POST /api/v1/admin/quick-order/import` answers a row whose product or variant the administrator cannot see — by its SKU or a variant SKU — exactly as an unknown SKU (`product_not_found`, counted as one); attribute columns are matched against the visible variants only, so columns naming a hidden variant answer as a combination no variant has (`variant_not_resolved`) and a hidden variant never makes a row ambiguous. The administrator is the request's; the visibility scope read is not caught, so a scope that cannot be read answers 5xx. The manifest declares `degrades-without` on `product_visibility_rules` (`adminProductVisibilityPort`). The "Quick order on behalf" screen shows the refusal once, marks the refused preview rows and keeps both builds disabled, with the reason beside them, until a new preview. The package gains the optional `lucide-react` peer dependency for the row mark's icon.
  - `@endora-commerce/mod-product-visibility-rules`: the documentation page (en and pl) lists the quick order on behalf of a customer among the admin surfaces: its import is narrowed, its build refused per line.

- f3c2d7c: The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

  - `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
  - `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
  - `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
  - `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
  - `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
  - `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

  The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.

### Patch Changes

- f3c2d7c: Admin UI fixes to the product visibility screens (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules`: a second sidebar entry, _Website rules_, after _Product visibility_ (same permission; absent while the module is off); threshold labels read "catalogue price above zero" and "has a catalogue price, including zero (“no fixed price”)"; a role mapping stays focusable while it saves, asks before a mapped role is left with no mapping, and says what the role now sees; the website-rule preview moves focus to Confirm when ready, says refusals in its live region, offers a new preview after about 75 s and retries once after a transport error; the rule editor starts with one condition and offers "Load the current version" after a conflict; only active currencies are offered in the category and rule dialogs; the configuration screen re-reads while catalogue prices are rebuilt, says when sales channels could not be loaded, and focuses the role row a role-editor link points at. `@endora-commerce/mod-catalog`: the product list's visibility banner names the category in one sentence, or says it without a name.
- f3c2d7c: `productVisibilityOverviewResponseSchema`: each role gains `handlesQuoteRequests: boolean` — the role holds `rfqs:handle` (`PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION`) as the platform resolves a permission, the code itself or the wildcard `*` (`specs/202-product-visibility-rules/` FR-024). Additive: a reader of the overview may ignore it. `@endora-commerce/mod-product-visibility-rules`: the configuration overview reports it, and removing a role's mapping asks first only for a role that handles quote requests, in definite words ("This role handles quote requests. Until it is mapped again it will see no products."); removing any other role's mapping applies at once.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the visibility category dialog is as wide as the rule editor and gives a condition's catalogue price threshold the rest of the row next to a narrow currency field, so the longer threshold option is no longer clipped. The module guide now says what an administrator without `sales_channels:read` sees and cannot do, and when a governed channel's products show on the storefront.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the product visibility screens no longer report an error to an administrator whose role may not read sales channels (no `sales_channels:read`). Both screens say once that channel names are hidden; a governed channel reads "Sales channel 1 (name hidden)" on the website rules screen and a designation's channel "Sales channel (name hidden)" on the configuration screen, never its id; the attach and designation dialogs offer no choice among hidden names and say why, and a price book on exactly one channel is designated on that channel. Any other failure to load the channels still shows "Sales channels could not be loaded." In the rule editor the price threshold takes the rest of the row next to a narrow currency field, so its longer option is no longer clipped.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules`' documentation page (en and pl) is now the operator and integrator guide (`specs/202-product-visibility-rules/`): the module ships off and nothing changes until it is switched on; configure it right after the first enable, because an unmapped role holding `rfqs:handle` sees no products from then; switching it off lifts every restriction and keeps the configuration; a role holding `*`, `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` is always unrestricted and cannot be mapped; catalogue price books, visibility categories, role mappings and the configuration API; website rules, what a governed channel refuses and what a connector needs (nothing); when each change takes effect; every admin surface that returns product data with its treatment — narrowed, absent, refused `403` or accepted — and why; the accepted oracles; and that order and quote lines are not checked against a category in this release.
- 530ef9e: Fixes to the product visibility rules (`specs/202-product-visibility-rules/`):

  - `@endora-commerce/mod-product-visibility-rules`: the website-rule worker runs its membership passes (`apply`, `evaluate`, `reconcile`) one at a time across processes, under a Postgres advisory lock. A pass that finds another running does not wait: an evaluation is skipped until the next 30 s poll, an apply or a reconcile is put back on the queue for 15 s. Each is logged at info. `startWebsiteRuleWorker` takes a required `lock` (`createWebsiteRulePassLock(emFactory, log)`), and `runWebsiteRuleJob` takes it as a sixth argument and answers `'ran' | 'skipped' | 'deferred'`. The steady-state evaluation no longer clears a product's mark when a flags generation swap or a flag refresh re-marked the product while the evaluation ran, so such a product no longer keeps a stale channel membership until the hourly reconcile.
  - `@endora-commerce/mod-price-lists` and `@endora-commerce/mod-inventory`: a composition that passes `productVisibility` without `resolveAdminUserId` is refused on the first admin request that needs the caller's product scope, as `@endora-commerce/mod-catalog` already refuses it, instead of answering with the system's unrestricted scope. The modules' own compositions pass both and are unaffected.
  - `@endora-commerce/mod-catalog`: a bulk edit's Restore (`product.bulk_update.restore`) shows on the dashboard's Recent Activity card again, as "restored product". The restricted bulk-operation list matches selections to products by primary key, and a bulk edit reads the requester's product visibility and a channel status's governance once per 25 products instead of once per product.

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the website rule's admissions ledger records the product's effective channel status at admission (`website_rule_admissions.admitted_channel_status`, migration `Migration20261130T111117ProductVisibilityRulesAdmittedChannelStatus`). The first channel-status write after admission is exempt from the reactivation hook only while it starts from that status, so a bulk channel status change in between (not hooked) no longer hands the product editor's next change to active the exemption: it evicts the product and the rule re-admits it. Rows admitted before this release read `null` and are never exempt.
- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): a website rule's apply and evaluation write a channel's joins and leaves per batch through the kernel's set-based membership writes, with the admissions ledger and the admitted channel status read once per batch instead of per product. Every product still gets its own membership audit row and event.
- f3c2d7c: Website rule fixes (`specs/202-product-visibility-rules/`). The evaluation poll reconciles every governed channel after the module was switched off or on — on either axis, however short the pause — and no longer after a mere worker stall: every process records a change of the module's presence it observes in a shared epoch (through `effectiveState.onPresenceInstalled`), and the poll reconciles when the epoch moved since its last such reconcile, storing it only once the reconcile succeeded. `governedChannels()` and the deleted-channel sweep resolve every attached channel in one read instead of one lookup per attachment, and a single channel's questions (`meetsRule`, `excludedOnlyByRule`) read that channel alone. `WebsiteRuleService.limits` is frozen at composition; `withLimits()` answers a sibling service with some limits replaced.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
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
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
