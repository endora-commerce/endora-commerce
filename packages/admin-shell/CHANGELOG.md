# @endora-commerce/admin-shell

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1

## 0.118.0

### Minor Changes

- 61d85b6: A screen that the operator's role may not open no longer reads "Page not found". It now says that the role lacks a permission. It names that permission by the label the role editor shows, or each one when any of several opens the screen, and tells the operator to ask an administrator who manages roles. An address that exists nowhere still says "Page not found". So does a screen of a module that is switched off or not installed (#3555).
- 470fd2f: On `/platform/modules` a module that others need, or that needs one that is off, has a disabled switch with the reason beside it, instead of a confirmation that always ended in `409` (#3838). `ModulePresence` gains the optional `activationBlockedBy`: the modules a flip would be refused for, by the rule the refusal uses.
- 2c5e076: On **Platform → Modules**, switching off a module that keeps customers' personal data while it is off now says so in the confirmation: the data of customers who delete their account stays in that module until it is switched on again, and switching it on lets its next erasure pass remove it. The question and its answer are unchanged.

### Patch Changes

- 79e93a5: The sidebar and the profile name a role the platform seeds in the interface language. The breadcrumb above "Page not found" says so, instead of naming the screen that is not there.
- 0f01448: The page now says which language it is in: `<html lang>` follows the language of the panel's texts, from the first loading screen and on every change of language, so a screen reader reads a Polish panel as Polish. The sign-in page, whose texts are English only, says English.
- 2a326b1: The admin panel asks for the command palette's actions once per page load, after the module presence is known. It used to ask twice (#3787).
- 26f2f4d: Every admin screen has a breadcrumb in the panel's language (#3882). The trail of the shell's own screens now comes from their menu entries, as a module's does, and the screens without a menu entry set their own title. A screen that has neither still shows the words of its address: name it with `useBreadcrumbTrail`.
- fc43ef6: On a phone the top bar shows the name of the current screen in full or on two lines, with its nearest linked parent shortened first, and the language switch shows the language code instead of an arrow (#3882). The CMS screens draw the breadcrumb like every other screen; the class `b2b-topbar__crumbs-inner` is gone from the theme.
- ca93a95: The CMS block and template editors open read-only for an administrator without the permission to edit CMS content, as the page editor already does: a notice says why, the settings and the canvas are locked, and no Save is offered. Sign out now asks about unsaved changes first (Stay, Discard, or Save and continue), as a link and the command palette do; signing out after a period of inactivity does not ask.
- 1e5a5a2: Dictionaries have a read permission, `dictionary.read` ("View dictionary registry"), issue #3238. Every admin `GET` under `/api/v1/admin/dictionary/` (countries, currencies, languages, translations and the orphan report) answers a role holding `dictionary.read` or `dictionary.write`; every write and the cache invalidation stay on `dictionary.write` and answer `403` to a role holding only `dictionary.read`. The `/dictionary` and dictionary audit routes and sidebar entries accept either code, and a role without `dictionary.write` sees every entry read-only: no Add, no reordering, a row menu with View only, no Save, no translation or country-link changes, and no Invalidate cache. The two command palette actions stay on `dictionary.write`. No existing role is changed: an operator adds the code to a role on Access → Roles.

  `@endora-commerce/admin-shell`: a comment naming the codes that open `/dictionary` now says either code opens it.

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

- 850f583: _Platform → Modules_ and _API description_ say which permission they need when the role may not open them, instead of an empty list with _Retry_.
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [bf8f9f4]
- Updated dependencies [5beb1b7]
- Updated dependencies [16ce667]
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
- Updated dependencies [c7fbaf3]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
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
- Updated dependencies [68482aa]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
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
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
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
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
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

## 0.117.0

### Patch Changes

- 3360bab: Links to the import centre open it at the matching card: redirects, SEO metadata and, from the home screen, stock. _Import a file_ on the list of redirect imports is shown only to a role that may import redirects (#3130).
- 560ba33: Choosing another screen in the command palette, or opening a notification, now asks the same question about unsaved changes as a link does, instead of leaving the screen and losing the input. `confirmLeaveScreen(action)` from `@endora-commerce/admin-kit/lib` runs a navigation made from code outside the current screen once every screen holding unsaved changes has let it go; with nothing unsaved it runs at once. A link is still asked about once, and a screen that navigates itself after a successful save is not asked.
- 032910f: Global search finds a record by its number written as the lists show it: `#120` searches only the numbers of orders, quote requests, sales opportunities, projects and tasks, and works below the minimum search length (`#1`). The contracts export `ADMIN_SEARCH_NUMBER_FIELD`, `adminSearchNumberOf` and `isAdminSearchTextLongEnough`.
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
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0

## 0.116.0

### Patch Changes

- cf6a91c: The command palette re-reads its actions when the session's surface flags change, so an action
  conditioned on a flag appears or disappears after a settings write without a reload.
- 30c1a96: A module's sidebar entry declaring `whenSetting` is shown only while the session's surface flag
  has the value it asks for (`specs/209-quote-led-crm/` R-11); a flag the session does not know
  reads as its declared default, `false`. Entries without one are unchanged.
- 0493170: Built with TypeScript 6.0 (`typescript` `^6.0.3`, was `^5.9.3`). No exported symbol, signature
  or type changes. What the published files differ in:

  - **Declarations, `@endora-commerce/contracts` only.** A few `z.ZodEnum<…>` object types — in
    `megamenu`, `page-builder-props`, `product-feeds` and `promotions`, `megamenuPresentationSchema`
    among them — list their members in another order (`link` before `catalog`, for example).
    TypeScript treats the reordered object types as the same type, so code compiled against 0.115.0
    compiles unchanged. No other package's `.d.ts` changes.
  - **JavaScript, every package listed here.** TypeScript 6 drops comments written inside JSX
    expressions, such as an `eslint-disable-next-line` before an element. Nothing else in the emitted
    code differs.

  The declarations still compile under TypeScript 5.9, so a consumer does not have to move to read
  them. One thing a TypeScript 6 consumer can meet that it did not before, though the files are as
  0.115.0 shipped them: `PageBuilderEditor` (`@endora-commerce/mod-cms/admin-ui`) and the email
  editor (`@endora-commerce/page-builder-admin`) import `@puckeditor/core/puck.css` and
  `@endora-commerce/cms-components/styles.css` for their side effect, and `tsc` copies those imports
  into the emitted `.d.ts`. TypeScript 6 checks them (`noUncheckedSideEffectImports`), so a program
  compiling those declarations with `skipLibCheck: false` and no `*.css` declaration reports TS2882
  there. A Vite program has one through `vite/client`; any other declares
  `declare module '*.css';`.

  The four module admin layers that import a stylesheet for its side effect (`cms`,
  `document_templates`, `forms`, `newsletter`) declare it for their own build in a
  `src/admin/stylesheets.d.ts`, which `tsc` does not emit.

- 4298b01: A module's admin screen can now add its own breadcrumb crumbs with `useBreadcrumbTrail` from `@endora-commerce/admin-kit/components`, for example the name of the record it shows. The admin shell appends them to the trail it derives from the route. A crumb whose label is still empty while the record loads reads "…", never the record's id. A path no route derives a trail for shows the screen's crumbs in place of the raw URL segments. The crumbs disappear with the screen and are ignored on any other path. The organization detail screen uses the hook and shows the organization's name in the breadcrumb.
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
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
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
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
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
  - @endora-commerce/admin-kit@0.116.0

## 0.115.0

### Minor Changes

- 87fe1f4: The admin's language menu offers every enabled translation language
  (`specs/206-module-translation-overrides/`, WP-5, FR-013). When it first opens it reads
  `GET /api/v1/admin/i18n/languages` and lists each language in its own name, with the share of the
  interface translated where it is incomplete (the new `core` key
  `appShell.languageIndicator.completeness`, in English and Polish); until the list arrives, or if it
  cannot, it offers English and Polish. The menu and its trigger no longer show flags. The command
  palette and the global search ask in the admin language itself; the boot skeleton's name reads the
  shipped language an admin language falls back to. The shell's ESLint config refuses `Intl.PluralRules` in `src/`.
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

### Patch Changes

- c2fd547: The Form extensions screen says where a slot field anchored to a contributed record tab sits —
  "Start of tab …" or "End of tab …" (`specs/197-universal-record-tabs/` FR-050). The platform's
  lifecycle bundle gains `platform.formExtensions.anchor.tabStart` and `…tabEnd` in English and
  Polish.
- ae99f42: A sidebar entry contributed by `_i18n` is labelled from the `core` namespace, where that module's bundle is served, instead of rendering as a missing key (`specs/206-module-translation-overrides/`, WP-4). Every other module's entry is labelled from its own id, as before.
- 3cf4582: The Form extensions presence-unreadable warning and the Modules degraded note gain a Retry button that calls `useModulePresence().refresh()`, disabled while the refresh runs. `ModulePresenceProvider.refresh` collapses a double-click to one in-flight fetch. New `platform.formExtensions.retry` and `platform.modules.retry` strings ship in English and Polish; the Modules warning icon is `aria-hidden`.
- b921632: `AppShell`: PageDown, Space, End and the arrow keys scroll the page again when nothing is focused, and after navigating from the sidebar or the top bar the focus moves to the page's `<main>` (focusable by script only, `tabIndex={-1}`), so the keys scroll the new page and Tab continues into it. A page that focuses its own field and an open dialog keep their focus (issue #2295).
- 8099ebb: `AppShell` wraps `<main>` in a `.b2b-main-scroller` and `<main>` is no longer a scroll container, so the sticky Save bar of a long editor stays in view while the form scrolls instead of scrolling away with the page (issue #2295).
- 9b4c362: `IdleLogout` tells the server an administrator is active: on mouse or keyboard activity it reads `GET /api/v1/admin/me` at most every five minutes, or every half idle window when that is shorter. The server now ends an administrator session idle for the `admin.idle_logout_minutes` window, and sees only requests, so an administrator working in a page that makes none — writing a long text — stays signed in.
- Updated dependencies [e8de3cb]
- Updated dependencies [b752e4d]
- Updated dependencies [4115dc6]
- Updated dependencies [c1d7c84]
- Updated dependencies [18d8d1f]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [ab3b096]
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
- Updated dependencies [87fe1f4]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [23af52e]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b921632]
- Updated dependencies [8099ebb]
- Updated dependencies [427d4e2]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [e8e4564]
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
  - @endora-commerce/admin-kit@0.115.0

## 0.114.0

### Minor Changes

- 9ad3c39: New `/platform/policy-points` screen (`specs/188-policy-points/` FR-015, FR-026), with its AppShell
  entry under Platform: every declared policy point with its owner, combiner, budget and failure
  treatment, and every participant with its chain position, origin, whether the deployment granted it,
  reason codes, live presence and any observed override. Behind `platform.modules.read`.
- 6531e6b: **The _Form extensions_ platform screen** (`specs/193-admin-form-extensions/` WP-F; FR-072, US7).

  - New read-only route `/platform/form-extensions` and a _Form extensions_ entry under _Platform_, after _Command hooks_ (weight 950), under `platform.modules.read`.
  - One section per declared form, with its mode, owner and declaring module, and a _Not rendered_ badge naming the module that is switched off. A fields table lists each field's section, type, whether it is required, the kinds it accepts, and the overrides, one per module with its origin, its kinds, _Switched off_ when the module is off, and _Granted by the deployment_ on a package override.
  - A slot-fields table per form, from the bundled admin contributions, with each slot module's presence; a slot module the deployment does not compose is not shown.
  - The screen shows no operator-layer rows, and links to _Custom fields → Form layout_ for a holder of `custom_fields:read`.

### Patch Changes

- de0e9c6: **The _Form extensions_ screen keeps its slot fields when module presence cannot be read** (issue #2113, `specs/193-admin-form-extensions/` FR-072).

  - When the module-presence request fails, `/platform/form-extensions` keeps every form's slot-fields table instead of dropping them all, and shows a warning that presence could not be read, so the slot fields' _Switched off_ marks may be missing or out of date. The code overrides' marks are the server's and are unaffected. `_lifecycle` ships the note as `platform.formExtensions.presenceUnknown` in `en` and `pl`.
  - The screen's sidebar entry, its `open-form-extensions` palette action and its empty state draw `Puzzle` instead of `ClipboardList`, which _Custom fields → Form layout_ draws.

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
- Updated dependencies [b616b85]
- Updated dependencies [67944e2]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [438e82a]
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
- Updated dependencies [0e3f0cd]
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [d12ef9a]
- Updated dependencies [f2715a9]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [06fe853]
- Updated dependencies [74de9d9]
- Updated dependencies [f85c47b]
- Updated dependencies [f85c47b]
- Updated dependencies [de0e9c6]
- Updated dependencies [38c65c7]
- Updated dependencies [abbb71e]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [ffb5695]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [8dbb5ac]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/admin-kit@0.114.0

## 0.113.0

### Patch Changes

- 18c3122: Declared forms in the admin kit (issue #2006, `specs/193-admin-form-extensions/` WP-C). Additive only: no existing export changes.

  - `./components`: `useDeclaredForm(options)`, `DeclaredFormProvider`, `DeclaredFormSection`, `DeclaredFormNotices` and `useDeclaredFormSubmission()`. A host renders the fields of a form declared with `defineAdminForm` through them. They apply the effective overrides (label, help and placeholder, hidden, read-only, `visibleWhen`, a replacing control), place the slot fields of present modules the operator may see, run the browser-side field rules over the server's held set, split the submission into `{ core, extensions }` and map a refused save onto the fields with `applyError(error)`. Also `PLATFORM_CONTROL_COMPONENTS`, `PlatformControl`, `isPlatformControlId` and the `DeclaredControlProps` type: the components behind the contracts' `PLATFORM_INPUT_CONTROLS`.
  - `./lib`: `EffectiveFormsProvider`, `useEffectiveForms`, `useEffectiveForm` and `getEffectiveForms` (`GET /api/v1/admin/effective-forms`, fetched once a declared form mounts and again on every presence refresh). Also the pure half: `declaredFormLayout` and `declaredFormSections` (the contracts' `formLayout` over the server's order), `clientFieldViolations`, `isEffectivelyRequired`, `fieldValueChanged`, `checkPlatformFieldFormat`, `declaredFormSubmission` and `mapDeclaredFormError`.
  - `./zones`: `AdminContributionsProvider` also carries an entry's `fields`, `controls` and `fieldBehaviours`, read with `useAdminFormContributions()`.
  - `@endora-commerce/admin-shell` mounts `EffectiveFormsProvider` inside `ModulePresenceProvider`. It fetches nothing until a declared form renders.
  - `@endora-commerce/mod-i18n` adds the `core` keys `declaredForm.control.choose` and `declaredForm.control.customColor` in `en` and `pl`.
  - Additive props for the pickers the platform controls wrap: `CountrySelect` takes `ariaDescribedBy` and `invalid`, and `ColorPicker` takes `labelledBy`. A multiselect or colour field is a `FormField` group (`PLATFORM_GROUP_CONTROLS`), and its trigger is named by the label through `DeclaredControlProps.labelledBy`.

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
- Updated dependencies [bc3c341]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [18c3122]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [8b80bd6]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [ee5c111]
- Updated dependencies [dca8dc0]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [3b6b9cc]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/admin-kit@0.113.0

## 0.112.0

### Minor Changes

- 98c0411: The Admin UI sidebar's _System_ section, which had 18 entries, is now two sections (issue #1519, UX audit SHELL-11, owner decision DEC-02):

  - **Access**: Users, Roles, API keys, Credentials, Audit log.
  - **Platform**: Modules, Settings, Custom fields, Import/export, Bulk operations, Webhooks, Global search, PWA, Command hooks, API description.

  Host rows are now sorted by weight together with the contributed rows. Before, they always came first, so the API description sat above Settings.

  An administrator's own two-step verification is no longer in the sidebar. It is the **Security** tab of **My profile** (`/profile/security`), opened from the avatar or from the palette's _Account security_ action, which now targets that tab. `/security` redirects there, so old bookmarks still work. With `mfa` off, the profile has no tab strip and `/profile/security` opens the profile.

  **For module authors.** `AdminNavSectionNameSchema` gains `'access'` and `'platform'`, and `AdminZoneNameSchema` gains `'profile.security'`, the body of the Profile's Security tab, with empty props. `'system'` is deprecated but still accepted: the shell puts such an entry under _Platform_, so a module that ships separately keeps its row. It will be removed in a major release.

  **Upgrade notes.**

  - An administrator who had collapsed _System_ sees both _Access_ and _Platform_ collapsed. The preference is rewritten the next time they toggle a group.
  - A pin of `/security` in the sidebar's Pinned section no longer shows, because that destination is no longer a sidebar entry. The stored pin is kept but not displayed.

- 3f7b5ae: The browser's Back and Forward buttons now ask before they leave a screen with unsaved changes (issue #1605). `AdminRoot` mounts a data router (`createBrowserRouter` with `RouterProvider`, transitions still off) instead of a component `<BrowserRouter>`; the whole app is one splat route, so the shell's `<Routes>`, links and relative paths behave as before. `useUnsavedChangesGuard` asks Save / Discard / Stay and `useUnsavedChangesPrompt` asks with the browser's confirm, both through React Router's blocker. Only a history step to another path is asked about; a step that changes only the query is left to the screen. A project that composes its own tree under a component router keeps the previous behaviour: Back and Forward are not intercepted there.
- bfab5bd: **Breaking:** `GET /api/v1/admin/quote-requests` now answers one page instead of every quote request. The server applies `assignmentScope`, `organizationId`, `status`, `q` (a fragment of the business id, the organization name or the customer's name, or a whole id), `sort` (`updatedAt:desc` by default, `updatedAt:asc`, `total:desc`, `total:asc`) and the page (`page`, default 1; `pageSize`, default 25, at most 200). The `pagination` block is now true for the response: it adds `page`, `pageSize` and `total`, and `limit` and `hasMore` describe the page returned (`nextCursor` stays `null`; ask for the next `page`). An invalid `pageSize`, `page`, `sort`, `assignmentScope` or `organizationId` is refused with 400.

  To migrate, a client that read the whole list from one call must page through it with `page` and `pageSize`, or read `pagination.total` when it only needs the count. The contracts publish the query and the envelope as `adminQuoteRequestListQuerySchema` and `adminQuoteRequestListResponseSchema`.

  `SalesRepAssignmentPort` gains `listOrganizationIdsWithAssignments()`; an implementation of the port outside this repository must add it. The admin Quote Requests list now asks the server for each page, filter and sort, and offers a lowest-total sort. The home page's pending-quotes tile and the project link picker read the paged list.

### Patch Changes

- 7ec2630: The home page's new-orders tile now shows how many orders have the `new` status. It asks the admin orders list for one row (`pageSize=1`) and reads `pagination.total`. Before, it counted the rows on the page it got back, so it never showed more than 25.
- 84b89ed: The admin no longer shows raw translation keys or a "page not found" message while it starts (issues #1431 and #1485). After sign-in, `App` shows a loading skeleton shaped like the shell until the operator's translation bundle and the module-presence list have loaded. The skeleton is announced as a status in the operator's language. It also opens when either request fails, so it never stays on screen for good.

  `TranslationProvider`'s context, read through `useTranslationContext()`, has a new `ready` field. It is `false` until the provider's first bundle request settles, and `true` from the start when `initialBundle` is passed. After a language change it stays `true`, and the previous bundle stays on screen until the new one arrives.

  `App` takes an optional `translations` prop, beside `modulePresence`. It hands a bundle the caller already has to the provider, so the shell opens on its first render. A test that renders `<App/>` and checks the shell right away should pass it. `translations={{}}` keeps the old output, where every key renders as `scope.key`.

- e78d27d: Adds source comments only. Each comment marks a place where the new raw-enum lint rule is waived on purpose. Nothing these packages emit changes.
- fd27113: Content and system admin screens drop the page descriptions that repeated their title or spoke the implementation (issue #1436, UX audit 2026-11-17, DS-02). No description any more on: the CMS page, block and template editors, Brand, the blog post editor (once saved) and category editor (non-system), the Forms list, New form and Entries, the megamenu editor, the Comparisons list and detail, Settings, Settings groups, Cache, Modules, Command hooks, API description, Users, Roles, API keys, Webhooks, Taxes, Audit log, Credentials, the global-search configuration and results. The Brand cards for colour schemes, spacing and preview drop their intro line, and the Home stock-alert card its subtitle.

  Moved behind a ⓘ beside the title (`help`): the Modules screen's note on installation versus activation, the document-template default rule, and the Meta Ads note that standard events are always reported.

  Shortened to one line: the document templates, Meta Ads and LinkedIn Ads descriptions, the blog addresses description, the new post and new category notes, the CMS page editor's field notes (page fields, language version, breadcrumb parent and overlay, parent path, share image), the Brand scope and type-scale notes, the forms share-answer note, the megamenu click-navigates note, the Cache screen's two action notes, the API reference note, the reset-password note and the global-search settings note.

  Translation keys removed from both `en` and `pl`: `core` `platform.modules.description`, `platform.modules.cliHint` (now `platform.modules.help`), `platform.commandHooks.description`, `platform.apiDescription.description`, `home.stockAlerts.subtitle`, `adminUsers.page.descriptionPrefix`, `adminUsers.rolesLink`, `adminRoles.page.descriptionPrefix`, `adminRoles.usersLink`, `apiKeys.page.description`, `webhooks.page.description`, `taxes.page.description`, `auditLog.page.description`; cms `pageEditor.description`, `blockEditor.description`, `templateEditor.description`, `brand.description`, `brand.schemes.hint`, `brand.spacing.hint`, `brand.preview.hint`, `brand.layout.tierHint`; blog `postEditor.description.edit`, `categoryEditor.description.default`; forms `list.description`, `create.description`, `entries.description`; megamenu `editor.description`; comparisons `list.page.description`, `detail.page.description`; settings `page.description`, `groups.page.description`, `cache.page.description`; credentials `page.subtitle`; admin_search `page.configuration.description`, `page.results.description`. New keys: `core` `platform.modules.help`, document_templates `page.help`, meta_ads `customEvents.help`. A deployment that overrides a removed key can drop the override.

- b2b41eb: Page headers are shorter and every page has a heading (issue #1436). Home, Profile, the products list, product create and edit, the inventory and warehouse screens and Pricing settings now draw their title as a real page heading. Page descriptions that repeated the title or described the implementation are removed (categories, bulk operations, new price book, SEO, assets library, dictionary, products list, inventory, warehouses, home, profile); the rest are one short line, in English and Polish. Longer explanations — warehouses, Pricing settings, import/export and category taxonomy revisions — moved behind an ⓘ beside the title.
- 4fdc335: More admin screens follow the DS-03 rule that a frame inside a card is a defect unless it is a field (issue #1437, UX audit 2026-11-17).

  - **My profile** is one form card with three sections (identity, author profile, password) under the one Save, and the language preference, which is saved on its own, is the one card beside it. The language Save's result is a status line beside its button, with an icon, in place of a red or green box inside the card. The language select is named by its heading. The screen is on the kit's primitives.
  - **Organization detail, price display mode** (`price_lists`, `organization.detail.after`): the panel has a heading (_Pricing_) and renders as an `EditorSection`, so it follows the mount — one titled card at page level, a section inside a host card. It was a card without a heading.
  - **Return detail** (`returns`): comments and the accepted clauses are rows divided by a rule, not a bordered box each.
  - **Settings** (`settings`): a group's settings are rows divided by a rule inside the group card, not a bordered box each; a changed row keeps its tint and its _Unsaved_ badge.
  - **Form entry notes** (`forms`): notes are rows divided by a rule, not a bordered box each.

- 28181ed: One card implementation with density tokens (issue #1438, UX audit DS-04; SHELL-18 #1502). This
  changes how every admin card looks, including the cards third-party modules render.

  - `theme.css` declares `--card-pad` (16px), `--card-pad-sm` (12px), `--card-gap` (16px),
    `--section-gap` (24px), `--fs-page-title` (20px), `--fs-section-title` (14px) and `--fs-hint`
    (12px). A client can redeclare them after the import like any other token.
  - `Card`, `CardHeader`, `CardContent` and `CardFooter` pad with `--card-pad` (16px) instead of
    `p-6` (24px). `CardContent` drops its top padding only when it follows a `CardHeader`, so a
    card without a header no longer needs `className="pt-6"`. Every part carries a `data-slot`.
  - `CardTitle` renders an `h2` by default and takes `as` (`h2`–`h6`, or `div` to stay out of the
    heading outline); its size is `--fs-section-title` (14px, was 16px). A `CardTitle` that wrapped
    its own `<h2>` now nests a heading in a heading: pass the `id` to `CardTitle` and drop the inner
    element. A test that found a card title with `getByText` still does; one that counted headings
    now counts the card titles too.
  - `<Card flush>` removes the content padding and clips the corners, for a table that runs to the
    card's edge. New types: `CardProps`, `CardTitleProps`, `CardTitleElement`.
  - `.b2b-card`, `.b2b-card--clickable` and `.b2b-card__head` / `__title` / `__sub` / `__body` /
    `__body--flush` / `__foot` are **deprecated** but still published; they read the same tokens.
    The only visible change there is the header's vertical padding, 14px to 12px. Use `Card`.

  Every module's card call sites drop the `pt-6` workaround and the redundant `text-base` on
  `CardTitle`, and the 14 titles that wrapped their own `<h2>` carry the `id` themselves.

- 84ed7b6: Empty lists now tell "nothing here yet" apart from "your filters match nothing" (issue #1448). The products, inventory, warehouses, back-in-stock and pricing-override lists used to show one sentence for both. Now a list that its filters emptied offers _Clear filters_, and a list with no records offers its create action, if the operator may use it. The sales channels, credentials, online customers, invoice ledger deliveries, dictionary audit and command hooks screens show the kit's empty state instead of a plain grey sentence.

  - **`EmptyState`'s documentation** says where the block belongs. Use it for the page's or the tab's primary region. Keep a one-line sentence for pickers, inline sub-lists and side widgets.
  - **Header create buttons.** While a list is empty, its header no longer repeats the create button that the empty state carries: products, warehouses, inventory import, sales channels and credentials.
  - **Removed keys.** `catalog` drops `productsList.empty.prefix`, `.button`, `.suffix` and `.readOnly`. The empty catalog now uses `productsList.empty.noData.*`.
  - **Peer dependencies.** `mod-sales-channels`, `mod-credentials` and `mod-invoice-ledger` gain an optional peer dependency on `lucide-react` `^1`, which their admin screens now import.

- 36344ed: Content screens no longer nest a button inside a link, and their labels now name their fields (issue #1465).

  - **Newsletter**: _Export CSV_, _New campaign_, _New automation_ and the campaign's _Stats_ are each one link styled as a button (`<Button asChild>`), not a button inside a link. Before, each took two tab stops.
  - **CMS page, block and template editors** and the **megamenu editor**: Name, Slug, Code, Status and Description are wired through `FormField`. The page's public address describes its slug field.
  - **Megamenu item editor**: the URL, link target, variant, asset type, embed side and root category fields are tied to their labels. The per-language labels form a group, and each input is named by the group and its language.
  - **PWA**: the colour captions no longer appear as labels for nothing, and the push audience choice is a radio group named "Audience".
  - **Search boxes** on the CMS pages list, the blog post and tag lists and the transactional e-mails list are search fields with a translated name (EN + PL). Before, only a placeholder named them. The e-mails list placeholder now comes from the bundle.
  - **Prompt actions panel**: the instruction input has a name ("Instruction" / "Polecenie"). The busy line now sits in a status region that is mounted before it has text, so screen readers announce it.

  A structural admin test now rejects a button nested in a link, or a link nested in a button, anywhere in the admin sources.

- bb21b86: The admin sidebar's search entry is now a button styled as a search field (issue #1480). It opens the command palette when it is clicked or activated with Enter or Space, no longer when keyboard focus merely lands on it, and it carries an accessible name and `aria-keyshortcuts="Meta+K Control+K"`. Every collapsible sidebar group header, the Pinned section's included, now exposes `aria-expanded` and names the item region it folds through `aria-controls`; group headers and the search entry get a visible focus ring. The top bar's Help button, which had no action, is removed. The design system's `.b2b-topbar__hide-mobile` class, which only that button rendered, is removed with it.
- 79a17a3: The sign-in screen no longer shows English the kit hard-coded (issue #1481). When a password or code step fails without a backend message — the network dropped, the answer was not an error envelope — `AuthProvider` now leaves `lastLoginError` as `null` and sets `lastLoginReason` to `'sign_in_failed'` or `'verification_failed'`; the exported `LoginErrorReason` type gains those two members. A custom sign-in screen should word those two reasons itself, as `@endora-commerce/admin-shell`'s `LoginPage` does: before, it received `'Sign-in failed.'` or `'Verification failed.'` in `lastLoginError`. A `switch` over `LoginErrorReason` that was exhaustive needs the two new cases.

  The two-step verification step of `LoginPage` takes its words from the shell's pre-auth copy like the rest of the sign-in screen, and its code field is described by the error it caused.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- a4455db: The Home dashboard, the command palette's prompt mode and the admin kit's shared components now use one visual system: the kit's `ui/*` primitives and Tailwind utilities instead of the legacy `b2b-*` classes and inline styles (issue #1492, UX audit CAT-17).

  - Home (issue #1556): the quick actions are a short list of links instead of four full-width buttons. The stock-alert thumbnails use the sunken-surface colour token instead of a fixed grey gradient, so they follow the dark theme. The KPI tiles, the recent-activity feed and the stock alerts are kit `Card`s with `h2` titles, and the activity feed's loading state is announced.
  - Prompt mode: the clarification text box is the kit `Input` and now has a name.
  - Admin kit: `PaginationFooter`, the product browser and its trigger, `SaveSessionActions` and `RecordTabs` draw kit `Button`, `Select` and `Card` parts. The product browser's search box is the list toolbar's search. Its side-drawer frame stays until the kit has a drawer.
  - The theme still defines the classes these screens stopped using: `b2b-btn--default`, `b2b-field--addon`, `b2b-input-wrap`, `b2b-card--clickable`, `b2b-card__head`, `b2b-card__sub`, `b2b-card__title`, `b2b-card__foot`, `b2b-card__body--flush`, `b2b-filterbar`, `b2b-filterbar__search`, `b2b-kpi-grid`, `b2b-home-dashboard-grid` and `b2b-thumb`. A theme override that targets one of them no longer reaches these screens.

- 9f4eae3: The Modules screen (`/platform/modules`) is easier to scan (UX audit SHELL-12, issue #1520). It has a search box that matches the module's name, id or description and ignores case and diacritics. Filter chips (On · Off · Not offered · Locked) show how many modules each one holds, and the modules are grouped under the sidebar section their screens are in. Modules without a screen are listed last, under "Other modules".

  Switching a module on or off is now a switch in the _Your business_ column. Before, every module that was off showed a filled "Switch on" button. Turning a module off still asks for confirmation. A module that cannot be switched off shows a locked switch with its reason as the tooltip and the description, instead of printing the reason twice. The Recent Activity choice is a switch in a new _Dashboard_ column, which is shown only to an admin who may change it. A module's description, dependencies and lock reason are behind a disclosure on its row. What either switch does is unchanged.

  `ListPage` takes an optional `help`, passed to `PageHeader`'s ⓘ.

  Removed `core` keys: `platform.modules.column.actions`, `platform.modules.action.enable` and `platform.modules.recentActivity.{shown,hidden,hint}`. An overlay that overrides them should override the new `platform.modules.*` keys instead.

- 37fdbeb: Settings takes one sidebar row instead of three (issue #1550, UX audit SHELL-10). _Settings_, _Groups_ and _Cache and search index_ are tabs under the one _Settings_ entry in _System_; the cache tab is shown only to administrators holding `settings:write`, as its route requires. All three stay reachable from the command palette, and _Clear cache_ is now also found by "reindex", "search index" and "translations".

  - **Cache and search index** (`/settings/cache`) is one card with three rows — _Clear cache_, _Rebuild search index_, _Reload translations_ — each a label, a one-line effect and its button. The namespace list stays under _Clear cache_. No button is filled. The result or error of an action appears beside its button (an `InlineStatus`) rather than as a banner at the top of the page; a failed clear keeps the selection. The page title is _Cache and search index_.
  - **Sidebar active state**: a sidebar row now stays highlighted on the screens beneath it unless a more specific row is the one open — `/settings` is highlighted on `/settings/groups` and `/settings/cache`, and not on `/settings/pwa`. A parent row is also highlighted on a detail route that has no row of its own (for example `/inventory/<id>`).
  - A pinned _Setting groups_ or _Clear cache_ sidebar row disappears, because those rows no longer exist; pin _Settings_ instead.
  - The unused `quoteRequestsTab.expiry.help` string is shortened to one line; the full expiry rules remain in the Quote requests documentation.

- 389caa3: The **My profile** screen no longer has its own **Language** card (issue #1553, UX audit SHELL-17). The card had a second filled Save that competed with the form's, and it repeated the language menu in the top bar, which already saves the choice at once. The UI language is now changed only from the top bar; one muted line in the profile's **Identity** section says so. The Admin UI languages documentation page describes the top-bar menu instead of the removed card.

  `core` bundle keys removed: `profilePage.language.action.save`, `profilePage.language.failed`, `profilePage.language.saved`, `profilePage.section.language` and `profilePage.section.language.help`. A deployment that overrides them can drop the overrides. `profilePage.language.option.en` and `profilePage.language.option.pl` stay: the top-bar menu uses them. New key: `profile.languageHelp`, in English and Polish.

- 053a022: The execution plan on `/platform/command-hooks` explains each phase once, in a legend above the actions, instead of repeating both hints in every action (issue #1554). The actions are now sections of one card, with the owning module as each section's one-line description.

  The English and Polish text of `platform.commandHooks.plan.afterCommit.hint` is shorter. A deployment that overrides that key keeps its own text.

- cf7c013: The _Command hooks_ outbox tab is now the admin's standard list page (issue #1749). It pages with the same _Previous_ / _Next_ footer and rows-per-page choice as every cursor-paged list, which replaces _Load more_. A status change goes back to the first page. Retrying the last row of a page asks for that page again rather than showing an empty one, and focus moves to the results. Retry stays a visible button in each row, and a failed load still offers _Try again_. `listCommandOutbox` now sends an optional `limit`. Removed bundle keys: `platform.commandHooks.outbox.loadMore`, `.loadingMore`, `.end`, `.loading` and `.column.actions`.
- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 691414b: **The admin top bar's notification bell and language picker are kit menus, and every top-bar control is a 44 px target on touch screens (issues #1783, #1784).**

  - **`@endora-commerce/admin-kit`:** `./ui` now exports `DropdownMenuRadioGroup` and `DropdownMenuRadioItem`, a pick-one-of-N menu entry (`menuitemradio` with `aria-checked` and a check mark), and `DropdownMenuLabel`. On a coarse pointer, one rule in `theme.css` makes every control in `.b2b-topbar__actions`, and the mobile menu button, at least 44 × 44 px. The profile avatar keeps its 28 px circle and grows its target with padding. A mouse keeps the 34 px controls. The `.b2b-main .b2b-topbar__icon-btn` rule is removed: it matched nothing, because the top bar is not inside `.b2b-main`.
  - **`@endora-commerce/admin-shell`:** the bell and the language picker were hand-made `role="menu"` panels. They now use the kit `DropdownMenu`. Focus moves into the menu when it opens. The arrow keys, Home and End move between entries. Typing jumps to a notification by its title or to a language by its name. Escape closes the menu and gives focus back to the button. The bell's menu is named by its heading. _Mark all read_ is now the last entry, after a separator, so opening the bell with Enter lands on the newest notification; it keeps the menu open. While a language is being saved, the picker's button is `aria-disabled` rather than `disabled`, so keyboard focus stays on it instead of falling to the page. It still cannot be opened until the save ends. The save error from #1769 behaves as before.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- 79d15cf: The Admin UI has one, light theme (issue #1810). `@endora-commerce/admin-kit/theme.css` no longer declares the `.dark { --background: … }` token block: nothing applied it, and applied by hand it was incomplete, with a light page under dark cards and unreadable outline buttons. An instance that set `.dark` on an element by itself now gets the light tokens; to restyle the admin, redeclare the `:root` tokens instead.

  The `dark:` utilities are gone too: `Badge`'s `success` and `warning` variants, the `ScopedField` "unsaved" badge, the shell's not-found notice, and the amber and emerald notices and icons in the admin screens of admin users, catalog bulk operations, the page-builder translate action and header actions, CRM propagation outcomes, custom-field carry drift, document-template item tables, tax-ID scope, product feeds and settings. Without a `dark` variant definition, Tailwind 4 compiles `dark:` to `@media (prefers-color-scheme: dark)`, so on an operating system set to dark these elements turned dark on a light page. They now render the same on every system.

- fbc6c7c: The command palette (⌘K / CTRL+K) now tells a screen reader which result is highlighted (issue #481). The search input is a `combobox` that controls a `listbox`, every result is an `option` with a stable id, and the input's `aria-activedescendant` follows the highlight as the arrow keys move. Group headings label `role="group"` containers, and a record type that could not be searched is a disabled option. Keyboard behaviour is unchanged: focus stays in the input, `Enter` opens the highlighted result and `Alt+Enter` pins or unpins it.

  A pinnable result now says "Pinned" or "Not pinned" in its accessible name and carries `aria-keyshortcuts="Alt+Enter"`. The pin icon beside it is no longer a `<button>`: a result's children are presentational, so the icon is a pointer shortcut hidden from assistive technology, marked `data-palette-pin` and `data-pinned`. The theme's `.b2b-palette__pin[aria-pressed="true"]` selector is now `.b2b-palette__pin[data-pinned="true"]`; a deployment stylesheet that targets the old selector must follow.

  New `core` bundle keys: `appShell.palette.pin.statePinned`, `appShell.palette.pin.stateUnpinned`, `appShell.palette.results` and `appShell.palette.title` (the palette dialog's name), in English and Polish.

- ed28329: Show an accessible, localized EN/PL error beside the top-bar language picker when saving the preferred language fails: the previous language is restored and another attempt is possible. Escape, an outside click or reopening the menu dismisses the error. A failed session refresh after a successful save keeps the new language (#1769).
- 1d7c160: Command palette: the "a prompt you confirmed earlier has finished" notice is now the first option of the results listbox, reachable with the arrow keys and opened with Enter, and its arrival is announced; the highlighted row is scrolled into view as the arrow keys move (#1404).
- 8922585: The admin shell draws its frame, top bar, notification bell, language picker, sign-in screen and boot skeleton with the kit's primitives and Tailwind tokens instead of inline styles (UX audit, issue #1492):

  - The notification bell and the language menu use the theme's surface, border and accent tokens, so they follow dark mode and a client's palette. The unread pill and the unread-row bar were fixed red and blue; they are now the destructive and primary colours.
  - The bell's name includes the unread count ("Notifications, 3 unread"), and an unread entry says so to a screen reader instead of relying on its colour bar and weight. _Mark all read_ is a kit ghost button, and entries highlight on hover and keyboard focus.
  - An entry's age is written in the reader's language ("5 min temu" in Polish) instead of always in English.
  - Breadcrumb links in the top bar take the theme's hover colour and underline, which the inline style suppressed. The wordmark in the sidebar is drawn in the theme's white.
  - Command-palette notes ("Searching…", an unavailable record group) no longer show a pointer cursor.

- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [932821f]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [cec9beb]
- Updated dependencies [d4bda8d]
- Updated dependencies [8e7684c]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [d0a6c2c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [61bdc2a]
- Updated dependencies [649d662]
- Updated dependencies [38adf84]
- Updated dependencies [7329865]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [d2d9d79]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [7be07f6]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [3f7b5ae]
- Updated dependencies [b98739c]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [31c0430]
- Updated dependencies [0686447]
- Updated dependencies [691414b]
- Updated dependencies [8a06dc5]
- Updated dependencies [e118ee4]
- Updated dependencies [5fb3cd3]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [bd47236]
- Updated dependencies [79d15cf]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [0e81803]
- Updated dependencies [2e287a5]
- Updated dependencies [fbc6c7c]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
- Updated dependencies [8a0ec92]
- Updated dependencies [81fcc3f]
- Updated dependencies [12c63fa]
- Updated dependencies [72637e0]
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0

## 0.111.0

### Minor Changes

- 190986e: **The _Command hooks_ screen** (`specs/176-command-hooks-outbox/` P4, FR-041) — **System → Command hooks**, at `/platform/command-hooks`, and from ⌘K / CTRL+K.

  - **Execution plan** (behind `platform.modules.read`): every action an installed module declares hookable, with its owner; its `beforeCommit` hooks as a numbered list in the order they run, and its `afterCommit` handlers as an unnumbered list. Each hook says whether its module is on.
  - **Outbox** (`/platform/command-hooks/outbox`, behind `platform.command_outbox.read`; the tab is hidden without it): the dead, waiting or in-progress deliveries, with the handler, attempts, last failure and dates, and a _Load more_ page. A failure's code is shown as stored, beside a sentence when the handler's module or the platform translates it.
  - **Retry** on a dead delivery, offered only with `platform.command_outbox.manage`.
  - Either tab's permission opens the screen (the System entry is gated on `platform.modules.read` or `platform.command_outbox.read`); a tab you cannot read is hidden, and an outbox-only operator asking for the plan lands on the outbox.
  - Retrying keeps keyboard focus on the list, a delivery someone else already retried leaves the list with its sentence announced, and a failed load offers _Try again_.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- 2e603f7: Admin screens confirm destructive and consequential actions in the kit's `ConfirmDialog` rather
  than the browser's `window.confirm()` (issue #313). This covers deleting, revoking, removing and
  resetting across these modules, switching a module off on the Modules screen, undoing a bulk
  edit, making a sales channel the default, and preparing a customer's basket from a quote. The
  dialog names the action on its confirm button (for example _Delete_, _Revoke_, _Unassign_), and a
  destructive question opens with focus on Cancel.

  The three native `alert()` calls are now notices on the page: deleting an attachment type that is
  still in use (`catalog`), unassigning a channel's default warehouse (`inventory`), and activating a
  megamenu binding that replaces another (`megamenu`, announced through a live region). Renaming a
  setting group (`settings`) uses a one-field dialog instead of `prompt()`. Removing a colour from
  the page builder's palette (`page-builder-admin`) is confirmed inline in its row, because the
  palette is already a modal.

  Several of these questions were untranslated English literals. They are now bundle keys in
  English and Polish: the country, currency and language deletes (`dictionaries`), the e-mail block
  and template deletes (`transactional_emails`), the setting-group delete and rename and the setting
  reset (`settings`), and the sales-channel delete and rebind questions (`sales_channels`). The
  assets-library folder delete no longer says "OK = … / Cancel = …". `mod-i18n` adds
  `common.confirm.title` and the subscription-cancel button labels.

  Two native dialogs stay on purpose: the unsaved-changes navigation guard
  (`use-unsaved-changes-prompt`), which has to answer synchronously inside the click it intercepts,
  and the settings screen's discard-on-channel-switch guard, which is the same kind of guard. They
  will be replaced together in a later change.

- edee74d: `@endora-commerce/admin-shell` now accepts Vite 8 as well as Vite 7: its optional `vite` peer
  dependency widens from `^7.3.7` to `^7.3.7 || ^8.0.0`. An admin application still building with
  Vite 7 needs no change. To move to Vite 8, raise `vite` to `^8` in the application's own
  `package.json`; keep `@vitejs/plugin-react` on `^5.2.0`, which accepts both majors. The package's
  own code and exports are unchanged. Vite 8 bundles with Rolldown, so an application that sets
  `build.rollupOptions` should check the Vite 8 migration guide.
- Updated dependencies [baa0dae]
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
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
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
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0

## 0.110.0

### Minor Changes

- 9d9c8df: Blog post authors and administrator author profiles (feature 171, US6–US7).

  An administrator keeps an avatar (a library asset) and an _about me_ text per language on their
  profile page: `PATCH /api/v1/admin/me` and `PATCH /api/v1/admin/admin-users/:id` take
  `avatarAssetId` and `bio`; an avatar that is no live asset is refused with
  `422 ADMIN_USER_AVATAR_NOT_FOUND`. The library counts an avatar as a use of the asset (reference kind
  `admin_user_avatar`). `admin_users` declares `assets_library` as a non-binding dependency.

  A blog post names one author, an administrator (`authorAdminUserId` on create and patch;
  `422 BLOG_AUTHOR_NOT_FOUND` for anyone but an active administrator). Editors with `blog.write` pick
  one from `GET /api/v1/admin/blog/author-candidates` (names and avatars only). The storefront shows the
  author's name, avatar and biography on the post page, the name on cards and a `Person` in the post's
  JSON-LD; an inactive author is still shown, a deleted one is not. `blog` now depends on `admin_users`.

  `@endora-commerce/contracts`: `AdminUserRecord.avatarAssetId` and `.bio`, and
  `AdminUserReadPort.findByAvatarAssetIds` — **an implementer of the port must add it**;
  `adminUserSchema.avatarAssetId`/`.bio`; `ADMIN_USER_BIO_MAX_LENGTH`; `blogAuthorSchema`,
  `blogAuthorCardSchema`, `blogAuthorCandidateSchema`, `blogPostAuthorAdminSchema`; `authorId` and
  `author` on post cards and the resolved post; `assetReferenceKindSchema` gains `admin_user_avatar`.
  `@endora-commerce/admin-kit`: `AdminMe.adminUser.avatarAssetId` and `.bio`.

- 248bf1b: The audit log names a customer who acted for themselves (issue #741; `specs/170-organization-roles/` FR-065). Before this change, a role, invitation or member change made by an Organization administrator on the storefront was shown as _system_.

  - `@endora-commerce/contracts`: `auditLogEntrySchema` gains `actorCustomerAccountId`, nullable and optional. A payload without it still parses.
  - `@endora-commerce/mod-audit-logs`: each row from `GET /api/v1/admin/audit-log` carries `actorCustomerAccountId` and `actorCustomerLabel`. The label comes from the `customer_account` audit reference, the same lookup already used for impersonated customers. The audit log viewer renders such a row as _Customer: <label>_. The audit log viewer falls back to the short account id when there is no label.
  - **Breaking:** in `GET /api/v1/admin/audit-log/recent-activity`, `actorKind` gains the value `'customer'` beside `'admin'` and `'system'`. For those rows `actorDisplayName` is the customer's label. A consumer that switches exhaustively on `actorKind` must handle the new value.
  - `@endora-commerce/admin-shell`: the Recent activity card prefixes a customer actor with _Customer:_.
  - `@endora-commerce/mod-customer-accounts`: the `customer_account` audit reference now names the person as `<first> <last> (<e-mail>)`, or the e-mail alone when the account has no name. Before, it was the Organization's name. Impersonation rows (`… (as <customer>)` on Recent activity) now name the person too. `registerCustomerAccountAuditReferences` no longer takes an `OrganizationDetailsPort`.
  - `@endora-commerce/mod-i18n`: adds `auditLog.actor.customer` and `home.activity.actor.customer` in English and Polish.

- cea1470: **Breaking (redirect contract):** `LoginPage` words a refused federated sign-in from its `federatedSignInError` code, with the English lines in `federatedSignInErrorCopy` (`preauth-login-copy.ts`; the pre-auth screen is English-only by construction). It never prints the `?error=` value: anything that is not a contract code, a crafted sentence or a sentence an older `mod-mfa` sent included, shows the generic "Sign-in failed". The `/expired/i` test on the message text is gone. The alert is titled "Session expired" for the federated code `sign_in_expired` and for `lastLoginReason === 'session_expired'` (an idle session that answered 401). Every other message is titled "Sign-in failed". Needs `@endora-commerce/mod-mfa` and `@endora-commerce/admin-kit` from the same release (issue #813).

### Patch Changes

- 5cbffb9: A signed-in admin who opens `/login` (a bookmark, a link in an e-mail) is redirected instead of seeing "Page not found" (issue #859). `App` gains a `/login` route for the authenticated tree. It leads to the `?next=` target when that is a path of this application, and to the dashboard (`/`) otherwise. Nothing else in the query is carried over, so `?error=` is still never shown.

  `readReturnTo(params, param?)` in `@endora-commerce/admin-kit/lib` takes an optional parameter name, which defaults to `returnTo`. It reads `next` by the same rule: a path of this application only, never a scheme, a host or `//`. Existing calls are unchanged.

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
- Updated dependencies [cea1470]
- Updated dependencies [29d7e90]
- Updated dependencies [7f2fa6e]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [b476f44]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [5cbffb9]
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [fc7db4c]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [974be57]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/admin-kit@0.110.0

## 0.109.0

### Minor Changes

- 476c5aa: The signed-in administrator's Admin UI preferences, kept on the server, and a Pinned section in the sidebar (feature 164).

  - **`useAdminPreference(key)` and `useAdminPreferencesStatus()`** (`@endora-commerce/admin-kit/lib`). `AuthProvider` now provides the signed-in administrator's preferences itself — no extra provider to mount. `useAdminPreference('sidebarPins' | 'sidebarCollapsedGroups' | 'sidebarRailMode')` returns the value and a setter that applies at once and saves in the background, newest value last, retried on reconnect and when the page returns to the foreground. `useAdminPreferencesStatus()` reports whether the preferences loaded and whether a save failed. A session seeded through `AuthProvider`'s `initial` without `preferences` reads the defaults; a fetched one without them opens with the defaults and saves nothing until a later load succeeds. `AdminMe` gains `preferences?: AdminPreferences | null`.
  - **Pinned sidebar section** (`@endora-commerce/admin-shell`). Every sidebar entry has a pin button after its link (a Tab stop of its own; always visible with a 44 px target on touch). Pinned entries appear first, in a section of their own, in the expanded sidebar, the mobile drawer and — as the first icon — the collapsed rail, where its fly-out lists the pins with an unpin button. A pin whose entry the administrator cannot see is not shown. Pinning and unpinning are announced.
  - **Reordering pins** in the expanded sidebar and the drawer, with the kit's `useReorderList`: drag a row, or focus its handle and use Space and the arrow keys (Escape cancels), or the up/down buttons on touch screens; every move is announced. A pin that is hidden at the moment keeps its place.
  - **Pinning from the command palette.** A result whose destination is a sidebar entry has a pin button beside it, and `Alt+Enter` (`⌥↵`) pins or unpins the highlighted result; `Enter` still opens it. No palette entry or group is added.
  - **`usePageSizePreference(scope)` is server-backed**, same signature: each list's page size is the signed-in administrator's, kept on the server per list (default 20); it is read when the list opens, so a change made on another device applies the next time the list opens. Folded sidebar groups (the Pinned section folds as `pinned`) and rail mode are server-held too, and present in the first render. Nothing is kept in `localStorage` any more.
  - **One-time carry-over on upgrade.** On first load the browser's remembered page sizes **for the signed-in administrator** are sent to the server — a value already there wins — and removed once it confirmed; another administrator's are left alone. The two old sidebar values (`b2b-admin.nav.collapsed-groups`, `b2b-admin.nav.rail-mode`) were not tied to an administrator, so they are removed without being imported: everyone opens in the default sidebar layout once.
  - **A failed save** keeps the change on screen and shows one dismissible notice below the top bar.
  - **New `core` strings** (`@endora-commerce/mod-i18n`, English and Polish): `appShell.pinned.*` (including `appShell.pinned.reorder.*`), `appShell.palette.pin.*`, `adminPreferences.saveFailed`, `adminPreferences.dismiss`.
  - **Theme** (`@endora-commerce/admin-kit/theme.css`): `.b2b-nav-row`, `.b2b-nav-pin`, `.b2b-nav-reorder-handle`, `.b2b-palette__pin` and the notice's classes.

- 11b0eb8: The contract surface of the new `tasks` and `projects` modules, one shared reference grammar,
  and a new sidebar section.

  **`@endora-commerce/contracts`** gains, exported from the package root:

  - `tasks.ts` — the Tasks admin API schemas (`TaskListQuerySchema`, `CreateTaskBodySchema`,
    `UpdateTaskBodySchema`, `TaskSummarySchema`, `TaskDetailSchema`, `TaskContextSchema` and their
    siblings, with inferred types), `TASKS_EVENTS` and the event payload types, `TASKS_ERROR_CODES`,
    and the interfaces another module uses: `TaskReadPort`, `TaskWritePort`,
    `TaskContextRegistryPort` with `TaskContextDescriptor`;
  - `projects.ts` — the Projects admin API schemas (`ProjectListQuerySchema`,
    `CreateProjectBodySchema`, `CloseProjectBodySchema`, `ProjectTemplateBodySchema`,
    `ProjectAnalyticsQuerySchema`, `ProjectDetailSchema` and their siblings), `PROJECTS_EVENTS` and
    the event payload types, `PROJECTS_ERROR_CODES`, and `ProjectReadPort`,
    `ProjectStageGuardRegistryPort` with `ProjectStageGuard`;
  - `record-references.ts` — the `[[<type>:<uuid>]]` reference grammar under neutral names
    (`recordReferenceTypeSchema`, `formatRecordReferenceToken`, `extractRecordReferenceTokens`,
    `splitRecordReferenceText`, `mentionedAdminUserIds`, `RecordReferenceSchema`), the `@@` lookup
    answer `RecordDocumentLookupResponseSchema`, and the shared `RecordHistoryPageSchema`;
  - `record-rich-text.ts` — the formatted-text grammar (`parseRecordRichText`,
    `formatRecordRichText`, `recordRichTextToPlain`, `isSafeRecordRichHref`).

  `ERROR_CODES` gains the codes the two modules raise — `TASK_NOT_FOUND`, `TASK_CONTEXT_INVALID`,
  `TASK_ASSIGNEE_INVALID` and the `PROJECT_*` codes of `PROJECTS_ERROR_CODES`.

  **`AdminZoneNameSchema` has a new member, `'task.detail.after'`**, with its props
  `TaskDetailZoneProps { taskId }` in `AdminZonePropsMap` — the zone a Task's screen mounts after its
  content. A consumer that switches exhaustively over `AdminZoneName` gets a compile error until it
  handles the new member.

  **The reference grammar reads five types where it read three**: `quote_request` and `task` join
  `product`, `order` and `admin_user`. Every CRM name — `opportunityReferenceTypeSchema`,
  `formatOpportunityReferenceToken`, `extractOpportunityReferenceTokens`,
  `splitOpportunityReferenceText`, `OpportunityReferenceSchema`, `parseOpportunityRichText` and the
  rest of `crm.ts` §9 and `crm-rich-text.ts` — is still exported, now as an alias of the shared
  one. A text stored before reads as it did. A consumer that switches exhaustively over
  `OpportunityReferenceType`, or indexes a `Record` by it, gets a compile error until it handles
  the two new members.

  **`assetReferenceKindSchema` has a new member, `'project_attachment'`** — a file a Project
  uses, which the media library then refuses to delete. A consumer that switches exhaustively over
  `AssetReferenceKind` gets a compile error until it handles the new member.

  **`AdminNavSectionNameSchema` has a new member, `'work'`**, and `@endora-commerce/admin-shell`
  declares the section after _CRM_, labelled "Projects & tasks" / "Projekty i zadania"
  (`appShell.section.work` in `@endora-commerce/mod-i18n`). It renders only while a module
  contributes a visible entry to it. A consumer that switches exhaustively over
  `AdminNavSectionName` gets a compile error until it handles the new member.

### Patch Changes

- 42b1038: `@endora-commerce/admin-shell` no longer carries its 67 re-export shims over `@endora-commerce/admin-kit` (`lib/api-client`, `lib/auth`, `components/ui/*`, `i18n/*` and the rest). The shell imports every one of those bindings from `@endora-commerce/admin-kit/lib`, `/ui`, `/components` or `/i18n` directly. None of the shims was reachable through the package's `exports` map, so nothing a consumer can import has changed: `AuthProvider` and the `AdminMe` / `AuthProviderProps` types are still exported from the package root, and are the kit's own bindings as before. A test that replaces one of these bindings with `vi.mock` must name the kit specifier (for example `vi.mock('@endora-commerce/admin-kit/lib', …)`, spreading the original module) — a mock on an old `admin-shell/src/...` path no longer has a file to resolve to.
- 1b1c43e: Both packages now declare `"sideEffects": ["*.css"]` in `package.json`. No JavaScript file in either package does anything when it is imported, so a bundler can drop every barrel member a consumer does not use. The CSS files the packages ship (`theme.css`, `tailwind.css`) are still treated as side-effectful, so a stylesheet imported from JavaScript is kept.

  The exported API does not change. In this repository's admin build, the entry chunk shrank from 2454.5 kB to 806.8 kB (gzip: 774.6 kB to 231.6 kB). A consumer that imported from the barrels gets a smaller bundle and does not need to change anything.

- ffb2aec: Every signed-in administrator can now read and acknowledge their own notifications on the Admin UI's bell, whatever their role. Before, the bell and its API needed `admin:read`, so a narrow role such as a sales representative had Task and CRM notifications recorded for them that they could never open.

  - `@endora-commerce/mod-admin-notifications`: `GET /api/v1/admin/notifications`, `POST /api/v1/admin/notifications/:id/read` and `POST /api/v1/admin/notifications/mark-all-read` are gated on an administrator session with no permission code. `admin:read` now decides only whether the `all_admins` broadcasts are listed, counted and acknowledgeable; for an administrator without it, a broadcast's id answers `404` like any notification that is not theirs. `AdminNotificationService.listForAdmin`, `markRead`, `markAllRead` and `countUnreadForAdmin` take a required `includeBroadcasts` flag. The module now depends on `admin_roles`, whose permission service answers that question. The permission's label is now _View notifications sent to all admins_.
  - `@endora-commerce/admin-shell`: the header shows the notification bell to every administrator while the Admin notifications module is on.
  - `@endora-commerce/mod-i18n`: the English and Polish labels of `admin:read` follow the new meaning.
  - `@endora-commerce/mod-tasks`: the module page says that every administrator reads their own notifications without a permission.

- 6e8d6d0: The ⌘K command palette now matches a query word by word: every word typed must occur somewhere in the row — its label, description or any keyword — instead of the whole query having to appear, contiguously, in one of them. A single-word query matches exactly what it matched before; matching stays case- and diacritic-insensitive.

  Before this, `kanał sprzedaży` did not find the `Kanały sprzedaży` screen, and `sales channels` did not find it in a Polish-language admin, because each word lived in a different field. The rule is the same for the Actions, Navigate and Assistant groups.

  `@endora-commerce/mod-sales-channels` adds the keyword `kanały` to its `open-sales-channels` palette action, so an English-language admin finds the screen by its Polish name too. The new keyword reaches the palette on the next boot, which reconciles `module_actions` from the manifest.

- Updated dependencies [42b1038]
- Updated dependencies [9b45768]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [c3165da]
- Updated dependencies [0e33ca9]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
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
- Updated dependencies [476c5aa]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [1b1c43e]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [42189ce]
- Updated dependencies [d9053a7]
- Updated dependencies [23489bf]
- Updated dependencies [f40ce92]
- Updated dependencies [55864a1]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
- Updated dependencies [1846755]
  - @endora-commerce/admin-kit@0.109.0
  - @endora-commerce/contracts@0.109.0

## 0.108.0

### Minor Changes

- 53e88c7: _Send feedback_ beside the release in the Admin UI sidebar (an icon of its own when the sidebar is collapsed), shown while the `admin_feedback` module is present. It opens a dialog — the feedback (required), the sender's e-mail (the signed-in administrator's, editable) and an optional phone — that posts to `POST /api/v1/admin/feedback`, and says every outcome: thanks, sending switched off on the instance, too many messages, or not delivered, always with `support@endora.software` to write to by hand and with what was typed kept. New `appShell.feedback.*` keys in the core bundle (EN, PL); `theme.css` gains `.b2b-sidebar__feedback` and `.b2b-sidebar__feedback-rail-row`.

### Patch Changes

- b4a47be: The _Send feedback_ dialog is drawn over the whole page again on a phone. It is now rendered into the document body instead of inside the sidebar, which coloured its title and labels with the sidebar's light text and — being a drawer moved with `transform` on narrow screens — confined the dialog and its backdrop to the drawer.
- 3a9dc6e: Raise `vite` to `^7.3.7`. It includes a dev-server fix that keeps module ids, not URLs, in `safeModulePaths`. `@endora-commerce/admin-shell`'s generated README lists the new peer range.
- Updated dependencies [0bd5a2b]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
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
- Updated dependencies [e1b173f]
- Updated dependencies [ef1318e]
- Updated dependencies [f42bbaf]
- Updated dependencies [c781cd6]
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [172597c]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
- Updated dependencies [53e88c7]
- Updated dependencies [8e10ba1]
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
- Updated dependencies [3a9dc6e]
- Updated dependencies [5bddd11]
- Updated dependencies [4a05f32]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/admin-kit@0.108.0

## 0.107.0

### Minor Changes

- bf9881f: The command palette finds records as well as screens and actions.

  On every open the palette asks `GET /api/v1/admin/global-search/capability`; when the answer names
  at least one record type, typing at least the minimum search length searches records after a 250 ms
  pause (the previous request aborted, a stale answer ignored) and shows one group per record type
  after _Actions_, with server-resolved titles, a status badge, a "more results" hint and a note for a
  type that could not be searched. Records join the palette's one Arrow/Enter list; a final row opens
  `/global-search?q=…`. A refused or failed probe — global search switched off or not installed —
  leaves the palette exactly as it was. A live region announces the number of records found.

  The `core` bundle gains five keys in English and Polish: `appShell.palette.records.searching`,
  `.more`, `.unavailable`, `.seeAll` and `.announce`, so a host needs `@endora-commerce/mod-i18n` at
  this version.

- 5865c59: The API description is available to administrators with the `platform.api_description.read` permission and to API keys with the `platform.api_description.read` scope.

  **`@endora-commerce/platform`.**

  - New permission `platform.api_description.read` (_Read the API description_), declared by `_lifecycle`'s manifest with English and Polish labels. The platform administrator grants it through an admin role.
  - `GET /api/v1/_openapi.json` and `GET /api/v1/_docs` now answer only an administrator holding the code or an API key whose scopes include it. Anybody else is answered `401 UNAUTHORIZED` (no administrator session or key, a customer session included) or `403 FORBIDDEN` (an administrator or a key without the code). Both stay outside the sales-channel access rule (`salesChannelAccess: 'open'`). Responses carry `Cache-Control: private, no-store`.
  - New admin route `GET /api/v1/admin/api-description`, gated on the same code, serving the same document to the Admin UI.
  - `buildServer` no longer mounts the two routes. It decorates the root instance with `apiDescription(): OpenAPIV3_1.Document` (built on first call, as before), and `_lifecycle` mounts the routes where `auth`'s `requireAdmin` port is available. A composition that mounts no `_lifecycle` serves no API description; one that called `buildServer` and read `/api/v1/_openapi.json` in-process reads `app.apiDescription()` instead, or sends credentials. `registerOpenApiRoutes` is removed; it was reachable only through the host-internal `./http/openapi` subpath.
  - The reference page loads `swagger-ui-dist@5.33.3` from jsDelivr with Subresource Integrity on both files (`swagger-ui.css` `sha384-Ov4/wv3j2bmct8cDc5X4ngJZohVPzEmc6uDPH8WeljUxO5vtoykvMEfbu9Vh6RaW`, `swagger-ui-bundle.js` `sha384-h00llMzD1afyNow1pDmnZKlHsUZgp9KE9HXLFXF2CvbwsBY0+WBO4f75SfGwvM4K`) and `crossorigin="anonymous"`; it used to load an unpinned version.
  - A command-palette action, _API description_, targets `/api-description` and requires the new code.

  **`@endora-commerce/contracts`.** `apiKeyScopeSchema` gains `'platform.api_description.read'`, so an administrator who holds the code can issue an API key that reads the API description.

  **`@endora-commerce/admin-shell`.** New kernel-served screen `/api-description` (_System → API description_, gated on `platform.api_description.read`): the document's title, version and endpoint count, a JSON download, and a link that opens the interactive reference on the API's own address in a new tab, carrying the administrator session.

  **`@endora-commerce/mod-i18n`.** The screen's strings and its navigation label in English and Polish (`platform.apiDescription.*`, `appShell.nav.platformApiDescription`).

  **`@endora-commerce/mod-api-keys`.** The module page lists the new scope.

### Patch Changes

- a57515b: The sidebar shows the release number in a section of its own: the logo, a divider, the version
  badge, a divider, then the rest of the sidebar. The badge no longer overlaps the logo's header.
  The collapsed sidebar still hides it and keeps the release in the logo's tooltip.
- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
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
- Updated dependencies [b8adc7f]
- Updated dependencies [86a88fd]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [2933bf0]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [a57515b]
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
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/admin-kit@0.107.0
  - @endora-commerce/contracts@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/admin-kit@0.106.0

## 0.105.0

### Minor Changes

- 1190180: The Admin UI says which Endora Commerce release it is talking to, and the health payload stops
  saying `0.0.0`.

  **A version badge in the admin header.** Under the wordmark in the sidebar, `AppShell` renders
  the release the API runs — `v0.104.0` — in the kit's `Badge`. It is read from a new endpoint,
  `GET /api/v1/admin/platform-info`, which any signed-in admin may call and which answers
  `{ "version": string | null }` (`PlatformInfoSchema` / `PlatformInfo`, new exports of
  `@endora-commerce/contracts`). With the sidebar collapsed the release moves into the logo's
  tooltip. While the number is loading, when the read fails — an API older than this release
  answers 404 — or when the platform cannot tell, the badge is not rendered at all; there is no
  placeholder. An instance needs no change: upgrade the packages and the badge appears.

  **`GET /api/v1/_health` reports the real release.** Its `version` was
  `process.env.npm_package_version ?? '0.0.0'`: the _host application's_ manifest version, which is
  `0.0.0` in every scaffolded instance, and a variable no package manager sets when a container
  starts the server with `node dist/index.js`. Every deployment therefore reported `0.0.0`. It is
  now the version of the `@endora-commerce/platform` package the process loaded, and `unknown` if
  that cannot be read. If you compared this field against `0.0.0`, or set `npm_package_version` to
  steer it, neither works any more.

  `npm_package_version` is no longer a declared platform environment input
  (`PLATFORM_ENVIRONMENT_INPUTS`), since nothing reads it.

  One key joins the `core` bundle in English and Polish — `appShell.brand.versionLabel`, the
  sentence a screen reader and the tooltip are given — and `@endora-commerce/admin-kit`'s
  `theme.css` gains `.b2b-sidebar__brand-row`, `.b2b-sidebar__brand-row--versioned` and
  `.b2b-sidebar__brand-version`; the sidebar header is 14px taller while a release is shown. A
  theme override that styles `.b2b-sidebar__brand`'s bottom border should move it to
  `.b2b-sidebar__brand-row`, which owns the divider now.

### Patch Changes

- a65b215: An administrator changing their own password has to supply the current one.

  **Breaking for API clients of `PATCH /api/v1/admin/me`.** The route used to store whatever
  `password` it was sent: a signed-in session was the only proof asked for, so anybody holding one —
  an unattended browser, a copied cookie — could replace the password and keep the account. A
  request that carries `password` must now carry `currentPassword` as well:

  ```jsonc
  // before
  { "password": "<new password>" }
  // now
  { "password": "<new password>", "currentPassword": "<current password>" }
  ```

  - `password` without `currentPassword` is refused with `400 VALIDATION_FAILED`, the issue naming
    the `currentPassword` field.
  - A wrong `currentPassword` is refused with `403 CURRENT_PASSWORD_INVALID`. It is 403 and not the
    401 the buyer-side change-password route answers with, because the Admin UI treats every 401 as
    an expired session and signs the administrator out.
  - A refused request changes nothing: a first or last name sent in the same request is not applied
    either.
  - A request without `password` is unchanged — first and last name stay editable without any
    password, and a `currentPassword` sent alone is ignored.

  The current password is checked with the same hash verification sign-in uses. Nothing else about a
  password change moves: the administrator's sessions and second factor are left as they were.

  `updateAdminUserSelfRequestSchema` in `@endora-commerce/contracts` gains the optional
  `currentPassword` field and the rule that ties it to `password`; `UpdateAdminUserSelfRequest` gains
  the field. `AdminUserService` in `@endora-commerce/mod-admin-users` gains `updateSelf(id, input)`,
  which the route calls, and `AdminUserService.update` no longer accepts `password` — it was the
  unverified write, and the route was its only caller.

  The other ways to set an administrator's password are untouched: creating an account,
  `POST /api/v1/admin/admin-users/:id/password` (a peer reset, gated by `admin_users:manage`) and the
  `admin_users create` command.

  **Admin UI.** The profile screen has a "Current password" field above "New password". It is asked
  for only when a new password is typed, and a wrong one is reported on the field itself, not in
  the page banner.

  **Sentences.** `errors.CURRENT_PASSWORD_INVALID` in the `core` bundle reads "The current password
  is incorrect." / "Obecne hasło jest nieprawidłowe." instead of the placeholders "Current Password
  Invalid." / "Błąd: current password invalid." — the buyer-side change-password route answers with
  the same code, so its message changes too. Three keys join the bundle in English and Polish:
  `profile.field.currentPassword`, `profile.field.currentPasswordHelp` and
  `profile.error.currentPasswordRequired`.

- 9260c36: An administrator's sessions are revoked when the credential behind them is withdrawn.

  Three writes used to leave every session of the account answering:

  - **Changing your own password** (`PATCH /api/v1/admin/me`) replaced the hash and nothing else, so
    a browser signed in elsewhere — the one the password was being changed because of — stayed
    signed in for up to thirty days. It now revokes **every other session of the account**: the
    sign-ins on other browsers and devices and the impersonation sessions the administrator started.
    The session the request was made from is kept, no new cookie is issued, and the profile screen
    stays open. A refused change (wrong or missing `currentPassword`) and a name-only edit revoke
    nothing.
  - **Deactivating an administrator** (`PATCH /api/v1/admin/admin-users/:id` with
    `status: 'inactive'`) and **deleting one** (`DELETE /api/v1/admin/admin-users/:id`) now revoke
    every session of the account. A permission check already refused an inactive account, but a
    route gated on the session alone — `GET` and `PATCH /api/v1/admin/me` among them — kept
    answering it, and reactivating the account brought the old sessions back.

  A peer reset (`POST /api/v1/admin/admin-users/:id/password`) already revoked every session and is
  unchanged. API keys are not sessions and are not touched; neither is the account's second factor.

  **A revoked session could come back.** `SessionService.destroyAllForAdmin` and
  `destroyAllForCustomer` cleared the Redis cache entries and then deleted the rows, so a request from
  a session being revoked could read the row in between and cache it again — after which it answered
  from the cache until its thirty-day expiry. Rows are deleted first now, and `loadSession` looks for
  the row again after filling the cache and takes the entry back out when it is gone.

  **Logins begun with the old password are withdrawn.** A pending second-factor challenge or setup
  ticket issued after the old password verified could still be completed after a password change, a
  peer reset, a deactivation or a delete. `MfaLoginPort` gains a required method,
  `invalidatePending(subject)` (**breaking for implementers**), which `mfa` implements with a
  per-subject generation counter in its challenge store, and `AdminUserService` calls it wherever it
  revokes sessions. `AdminUserService`'s constructor takes the lazily resolved MFA port as an optional
  fifth argument.

  **Write first, revoke second.** The self-service change, the peer reset, deactivation and deletion
  now persist the new state and then revoke, where the peer reset used to revoke first: a sign-in with
  the old password between the two steps kept a session nothing revoked. A refusal from the session
  port therefore surfaces as the request's error with the new password already in force.

  **Audit.** A self-service password change is now recorded as `admin_user.change_password` with
  `via: 'self_service'` — the action a peer reset already records with `via: 'peer_reset'` — where it
  used to be an `admin_user.update` indistinguishable from a rename. The entry carries neither the
  password nor its hash. A request that changes the name as well records an `admin_user.update`
  entry beside it; a password-only request no longer records one.

  **A session of an account that is not active is refused, revoked or not.** Revocation is a step
  each write has to remember, so the admin guard no longer relies on it: `requireAdmin` and
  `requireAdminAny` answer `401 UNAUTHORIZED` to a session whose administrator account is
  deactivated, deleted or gone. **This changes a status code:** a permission-gated route used to
  answer such a session `403 FORBIDDEN`, and a route with no permission code answered it in full. An
  active account that lacks the permission is still answered 403. The extra account read is made
  only on a route with no permission code and after a refused permission check, so a granted
  permission costs what it did. While `admin_roles` or `admin_users` is absent from the deployment the
  check is not made — it has nobody to ask — so `GET /api/v1/admin/module-presence` keeps answering in
  that state as before.

  **A new password equal to the current one is refused** on `PATCH /api/v1/admin/me` with
  `400 NEW_PASSWORD_UNCHANGED` ("The new password is the same as the current one. Choose a different
  password." / "Nowe hasło jest takie samo jak obecne. Wybierz inne hasło."). It would have reported
  a change, and signed the other sessions out, without changing the credential. The check runs after
  the current password is verified. The buyer-side change-password route and the peer reset do not
  make this check: the peer does not know the target's password, and comparing would tell them.

  **Log redaction.** The request logger censored `*.password`, `*.passwordHash` and `*.secret` but not
  `*.currentPassword` or `*.newPassword`, the two other names a password travels under in a request
  body. Both are on the list now, which `buildServer` and `createLogger` share instead of each
  carrying its own copy.

  **API — two breaking changes, named first.**

  - `AdminPermissionChecker` in `@endora-commerce/platform` gains a required method,
    `isActiveAdministrator(adminUserId): Promise<boolean>`; `PermissionService` in
    `@endora-commerce/mod-admin-roles` implements it. A hand-written checker passed to
    `createRequireAdmin` / `createRequireAdminAny` has to add it.
  - `AdminAuthService.changePassword` in `@endora-commerce/mod-admin-users` is **removed**, and the
    class's constructor loses its fourth argument (the audit port). The method had no caller,
    answered a wrong current password with 401 and revoked nothing; `AdminUserService.updateSelf` is
    the one implementation.
  - `AuthSessionPort.destroyAllForAdmin` in `@endora-commerce/contracts` takes an optional second
    argument, `{ exceptSessionId }` (`AuthDestroyAllForAdminOptions`), which spares that one session
    when it is one of the administrator's own; `SessionService.destroyAllForAdmin` in
    `@endora-commerce/mod-auth` implements it. A port implementation that ignores the argument still
    type-checks but revokes the calling session too.
  - `AdminUserService.updateSelf` takes an optional third argument, `{ sessionCookieValue }`, from
    which it works out which session to keep.
  - `ERROR_CODES.NEW_PASSWORD_UNCHANGED` joins `@endora-commerce/contracts`, owned by `admin_users`.

  A refused password change is not written to the audit log, as a failed sign-in is not.

  **Admin UI.** After a password change the profile screen says that the other sessions were signed
  out (`profile.info.passwordChanged`, English and Polish) instead of "Profile updated."

- 149ee85: The Admin UI tells an administrator whose account holds no role why the panel is empty. Such an
  account can sign in — `GET /api/v1/admin/me` answers 200 with `role: null` and no permissions —
  while every permission-gated route refuses it with `403 ADMIN_ROLE_REQUIRED`. The shell mounted
  normally, every gated sidebar and palette entry filtered itself out, and the sentence explaining
  the refusal was never shown because no page was left to request it. `AppShell` now renders a
  warning notice above the routed screen whenever the signed-in session's `role` is `null`, saying
  that the account has no role and that another administrator, or `admin:create` on the command line,
  has to assign one. The notice is an `Alert` from the design system, so it is announced
  (`role="alert"`) as well as shown.

  Two keys join the `core` bundle in English and Polish: `appShell.noRole.title` and
  `appShell.noRole.description`.

  No API, setting or permission changes.

- 8d4440f: The configured admin idle-logout window now applies to every administrator, not only to those whose
  role includes `settings:read`. The Admin UI learned the window by requesting
  `GET /api/v1/admin/settings/admin.idle_logout_minutes`, which requires `settings:read`: an
  administrator with a narrower role was answered 403 on every sign-in and was signed out after the
  built-in 60 minutes whatever the operator had configured.

  `GET /api/v1/admin/me` now carries the window as `idleLogoutMinutes` (`number | null`), described
  by the new `adminMeResponseSchema` in `@endora-commerce/contracts`, and the Admin UI reads it from
  there — it no longer calls the settings endpoint for it. `AdminMe` in `@endora-commerce/admin-kit`
  gains the matching optional field. The field is additive; the Admin UI keeps its 60-minute default
  when the field is absent (a backend older than this release) or `null` (the setting could not be
  resolved).

  The permission gate on the settings admin API is unchanged. No setting or permission changes.

- a7d3609: The command palette offers the AI assistant as soon as it is configured, without a page reload.
  The palette asked the backend whether the assistant was available once per page session and kept
  that answer, so an operator who had opened the palette before enabling the assistant and attaching
  credentials in Settings was shown the pre-save state — no **Ask the assistant…** row — until the
  page was reloaded, while the backend had reported `ready` from the first read after the save. The
  same remembered answer kept the row offered after the assistant was switched off, where every
  prompt then answered `409`. The palette now asks each time it is opened, paints the last known
  answer meanwhile, and withdraws the row when the question fails.

  The module's documentation page described three settings that do not exist
  (`prompt_actions.provider`, `prompt_actions.model`, `prompt_actions.api_key`). It now describes the
  ones that do: the provider, model and API key come from an `llm` credential configuration
  referenced by `prompt_actions.llm_credentials`.

  No API, setting or permission changes.

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [79bd849]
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
  - @endora-commerce/admin-kit@0.105.0

## 0.104.0

### Minor Changes

- dbf6778: An entry on the Admin UI's notification bell can be shown in each reader's language. Additive:
  a module that records entries as before is unaffected, and so is a consumer that reads only
  `title` and `body`.

  **`@endora-commerce/contracts`.** New type `AdminNotificationMessage` —
  `{ scope: string; key: string; params?: Record<string, string | number> }`, the bundle
  namespace (a module id, or `core`), a key in that bundle and what fills its `{name}`
  placeholders. `RecordAdminNotificationInput` gains two optional members, `titleMessage` and
  `bodyMessage`; `title` stays required and is the English sentence shown when the message
  cannot be resolved. `AdminNotificationRecord` gains the same two as optional members, so an
  existing implementation of `AdminNotificationRecordPort` — a test double included — still
  satisfies it.

  ```ts
  await adminNotifications.record({
    audience: 'admin_user',
    targetAdminUserId,
    kind: 'my_module.thing.done',
    title: `Thing ${number} is done`,
    titleMessage: { scope: 'my_module', key: 'notifications.done.title', params: { number } },
  });
  ```

  **`@endora-commerce/mod-admin-notifications`.** A migration,
  `Migration20261007T194748AdminNotificationsMessageKeys`, adds two nullable `jsonb` columns to
  `admin_notifications` — `title_message` and `body_message`; nothing is backfilled and existing
  rows read `null`. `adminNotificationRecordPort.record` stores a message and answers it, and
  **refuses** one it could not draw: a scope that is not a bundle namespace, an empty key or one
  longer than 255 characters, a param that is not a string or a finite number, and a
  `bodyMessage` without a `body`. `GET /api/v1/admin/notifications` answers `titleMessage` and
  `bodyMessage` on every item, `null` when the entry has none.

  **`@endora-commerce/admin-shell`.** `NotificationBell` resolves `titleMessage` and
  `bodyMessage` through the loaded translation bundles — the reader's language, then English —
  and shows the recorded `title` / `body` when the entry carries no message, when no bundle
  holds the key (the recording module is switched off or not installed), or when the template
  names a placeholder the entry has no param for. A raw key is never shown, and a param is drawn
  as text.

- 32775d5: The Admin UI's sidebar has a "CRM" section, placed after _Sales_. The shell declares no row in
  it: every entry is a module's contribution (`section: 'crm'`), so the heading renders only
  while a module contributes an entry the operator may see. Its label is `appShell.section.crm`
  in the core bundle, in English and Polish.

### Patch Changes

- 4d5f0dd: The admin dashboard shows its numbers on the first visit.

  After signing in, or after reloading the page on `/`, the four KPI tiles read "—" and the stock
  alerts card read "No products are currently low on stock" until the operator opened another screen
  and came back. `HomePage` decided which requests to send once, when it mounted, and it mounts in the
  same render as `ModulePresenceProvider` — which answers "absent" for every module until its first
  response arrives. So every request was skipped, and nothing went back for them when the answer
  changed.

  - **Each tile and the stock alerts card now owns its request**, and sends it when it is first
    shown. A surface belonging to a module that is off, or to a permission the role does not hold,
    still costs no request.
  - **A tile says what state its number is in.** A placeholder while the request is pending, and a
    message with a _Retry_ button when it fails — where it used to keep the same "—" for both and for
    a response that carried no number.
  - **The stock alerts card no longer reports a failure as an empty warehouse.** It has its own
    loading and error states; "No products are currently low on stock" is shown only when the
    request succeeded and returned none.

  Seven strings are added to the `core` bundle, in English and Polish: `home.kpi.error`,
  `home.kpi.loading`, `home.kpi.retry`, `home.kpi.retryLabel`, `home.stockAlerts.error`,
  `home.stockAlerts.loading` and `home.stockAlerts.retry`.

- Updated dependencies [32775d5]
- Updated dependencies [2f95785]
- Updated dependencies [32775d5]
- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [d8b4e1b]
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- @endora-commerce/admin-kit@0.101.1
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

### Patch Changes

- @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- d4a193c: The sign-in screen's "No account yet?" hint no longer tells the reader to run `pnpm --filter backend run admin:create` from the repository root — a command only a checkout of the Endora Commerce repository has. It now reads "Ask your platform administrator, or create one from the command line: see the Getting started guide", linking to the guide's new _Creating an administrator_ section, which spells the command for an instance, a production image and a repository checkout. The `loginCopy.footerPrefix` and `loginCopy.footerSuffix` keys are replaced by `loginCopy.noAccount` and `loginCopy.noAccountLink`, and `ADMIN_ACCOUNT_HELP_URL` is new beside them; none of the three is exported from the package's entry point.
- @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.10.7

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/admin-kit@0.9.7

## 0.10.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6

## 0.10.5

### Patch Changes

- f89d305: Add the `payment_method.list.integrations` admin zone so separately installed payment gateways can contribute their own configuration cards. Remove the five extracted gateways' breadcrumb and shared translation records from the free packages.
- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/admin-kit@0.9.5

## 0.10.4

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/admin-kit@0.9.4

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/admin-kit@0.9.2

## 0.10.1

### Patch Changes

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
  - @endora-commerce/admin-kit@0.9.1

## 0.10.0

### Minor Changes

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
  - @endora-commerce/admin-kit@0.9.0
  - @endora-commerce/contracts@0.11.0

## 0.9.1

### Patch Changes

- Updated dependencies [5bfefe0]
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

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

### Patch Changes

- 10a17f0: The liveness and readiness probe is the platform's, and `@endora-commerce/mod-health-checks` is gone.

  `GET /api/v1/_health` is now registered by `@endora-commerce/platform` itself: `composeApp`
  puts `healthRoutePlugin({ orm, redis })` at the head of the module plugins it returns, and
  `composeTestServer` does the same, so an instance serves the probe because it is an Endora
  instance rather than because a module the scaffolder happened to select is installed. It was
  not: `endora new instance` writes the closure over the modules declaring
  `activation.nonDeactivatable`, `health_checks` declared no activation block at all, and no
  manifest named it as a dependency — so a scaffolded instance answered 404 on the route
  `deploy/compose.prod.yml` healthchecks, its API container never became healthy, and its
  storefront, which waits on `service_healthy`, never started. Moving the route also closes the
  withdrawal: `assertDeactivatable` returns early for a module with no activation block, so
  `module:uninstall health_checks` was accepted and an operator could take the liveness endpoint
  off a running instance with one command. Owner ruling D-229.

  **What a consumer has to do.** Nothing, if the instance composes through `composeApp` or
  `composeTestServer` — the route arrives with the platform. Remove
  `@endora-commerce/mod-health-checks` from the instance manifest; it no longer resolves. The
  route, its path, its payload and its status codes are unchanged.

  `@endora-commerce/platform/composition` gains `healthRoutePlugin`, `registerHealthRoutes`,
  `platformHealthProbes`, `healthResponseSchema`, `HealthDeps`, `HealthProbeSources` and
  `HealthResponse`. No new subpath: `./http` is untouched, because no module names any of this.

  `MEILISEARCH_URL` and `npm_package_version` are declared by the platform now, with the
  sentences the dissolved manifest carried. `@endora-commerce/mod-search` therefore stops
  declaring `MEILISEARCH_URL` — one variable may not carry two descriptions, and a module may not
  describe a platform input — while continuing to read it and to declare
  `MEILISEARCH_API_KEY`. **An operator-visible consequence:** the surviving declaration is
  `optional`, where `search`'s was `required`. Both readers have always defaulted to
  `http://localhost:7700`, so the requirement was aspirational, but a prompt built from these
  declarations will no longer insist on the value.

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [c1d281f]
- Updated dependencies [52c2bfd]
  - @endora-commerce/contracts@0.9.0
  - @endora-commerce/admin-kit@0.8.1

## 0.8.0

### Minor Changes

- 16a9a6d: **`./theme.css` is withdrawn from this package.** It is now
  `@endora-commerce/admin-kit`'s (owner ruling D-219).

  **Old:**

  ```css
  @import '@endora-commerce/admin-shell/theme.css';
  ```

  **New:**

  ```css
  @import '@endora-commerce/admin-kit/theme.css';
  ```

  The import fails loudly rather than silently — `ERR_PACKAGE_PATH_NOT_EXPORTED`
  at the first build — so there is nothing to notice later.

  Nothing else about this package changes: it still peer-depends on the kit, and
  the kit's `./theme.css` is what its own screens render against. The subpath
  moved because 55 module packages declare the kit and **none** declares this
  package, so classes published from here would have been rendered by packages
  that cannot name their definer and cannot put a version range on it.

  `@endora-commerce/admin-kit`'s own changeset says what is in the file, what the
  new default palette is and how to override it.

- e811df3: New package: the admin application itself.

  `@endora-commerce/admin-shell` is the router, the sidebar and command palette,
  the breadcrumb trail, the sign-in screen and the four surfaces the platform owns
  rather than a module (the dashboard, the profile, `/platform/modules` and the
  not-found treatment). It was `admin/src`; an admin project now holds only
  `index.html`, `main.tsx`, its Vite and Tailwind configuration, its brand assets,
  its theme tokens and the generated contribution registry.

  The barrel is three members and they are the three lines of an entry point:

  ```tsx
  import { App, AuthProvider, registerAdminServiceWorker } from '@endora-commerce/admin-shell';

  registerAdminServiceWorker();
  createRoot(root).render(
    <StrictMode>
      <BrowserRouter>
        <AuthProvider>
          <App contributions={MODULE_ADMIN_CONTRIBUTIONS} />
        </AuthProvider>
      </BrowserRouter>
    </StrictMode>,
  );
  ```

  `contributions` is required rather than defaulted. The generated registry is the
  admin project's file and this is a package, so the shell cannot import it — and
  an `App` with no registry would render the host's own routes and none of the
  modules', which is a blank product that looks like a working one.

- fbe7317: The shell publishes its design tokens at a new subpath, `./theme.css`.

  It carries the `@theme inline` block, the `:root` and `.dark` token
  declarations, the `@layer base` rules and the 22-class `@layer components`
  legacy shim — everything an admin project used to hold in its own `index.css`.
  An instance now imports it and overrides a token by **redeclaring it after the
  import**:

  ```css
  @import 'tailwindcss';
  @import '@endora-commerce/admin-shell/theme.css';
  @import './tailwind.generated.css';

  /* last, so a redeclaration wins */
  :root {
    --primary: 262 83% 58%;
  }
  ```

  That works because every semantic token is an indirection —
  `--color-primary: hsl(var(--primary))` — so a utility this package's build never
  saw resolves against the consumer's `:root`. What a redeclaration cannot change
  is a value baked as a literal: the palette is overridable, Tailwind's spacing
  scale is not.

  **Why it matters to a consumer rather than to us.** The `@layer components` block
  defines `.page-header`, `.badge--warning`, `.alert--error`, `.btn--primary`,
  `.table` and eighteen others, and installed module packages _render_ them. Held
  in the consumer's own stylesheet, those definitions were frozen at the moment
  their project was created: a module release adding `.badge--info` would have
  rendered unstyled, in every existing project, with no error anywhere. They now
  belong to the package whose components render them and arrive with an upgrade.

  Additive: no existing subpath, export or symbol changes, and a project that does
  not import it is unaffected.

- e27bf6c: Every package that ships scannable UI now publishes its own Tailwind `@source`
  declarations at a new `./tailwind.css` subpath.

  A host compiling this package's utility classes no longer has to know where the
  package's sources are. Import the subpath from the stylesheet that builds your
  admin, and the package names its own layers:

  ```css
  @import 'tailwindcss';
  @import '@endora-commerce/mod-blog/tailwind.css';
  ```

  `@source` resolves relative to the stylesheet that declares it, so the paths hold
  wherever the package is installed. The file is generated from the package's layer
  inventory, ships in the tarball beside `package.json`, and its `dist` line is the one
  that matters to you — the `src` line beside it is inert in a published package and
  exists so that a checkout of this repository keeps scanning source in `dev`.

  **Nothing is removed or renamed**: every existing subpath resolves exactly as before.
  What is new is the obligation on the _host_ side, and it is a build error rather than a
  silent one. Before this, a host reached these packages with a glob over the monorepo
  (`@source "../../packages/**"`), which named a directory no installed tree has —
  and Tailwind reports nothing at all about a source that matches nothing, so such a host
  built green and rendered every screen unstyled. A host that now names a package that is
  not installed gets `Can't resolve`, and one whose tarball omits the file gets
  `ERR_PACKAGE_PATH_NOT_EXPORTED`.

  `@endora-commerce/cms-components` deliberately does **not** publish this subpath. It
  ships a finished, prefixed stylesheet at `./styles.css` and must not also be scanned by
  its host.

### Patch Changes

- Updated dependencies [16a9a6d]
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
- Updated dependencies [e27bf6c]
- Updated dependencies [5ba2e97]
- Updated dependencies [0ab2044]
  - @endora-commerce/admin-kit@0.8.0
  - @endora-commerce/contracts@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [68044b1]
- Updated dependencies [a85b425]
- Updated dependencies [4c9892c]
- Updated dependencies [972e7ed]
- Updated dependencies [b1589fd]
- Updated dependencies [316f44b]
- Updated dependencies [45e77bb]
- Updated dependencies [ebc08af]
- Updated dependencies [47c958f]
- Updated dependencies [b2552d5]
- Updated dependencies [7140eed]
- Updated dependencies [cebad9c]
- Updated dependencies [1d84094]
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
- Updated dependencies [214cbdb]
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
- Updated dependencies [e7bbadc]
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
  - @endora-commerce/admin-kit@0.7.0
