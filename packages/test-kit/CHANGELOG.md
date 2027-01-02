# @endora-commerce/test-kit

## 0.118.1

### Patch Changes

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

### Patch Changes

- ec5cb3b: **Breaking.** The checker that decides a field's `writePermission` and a module's `readPermission` is now a required input of a composition. Without it a composition used to look the checker up in the current scope, found none inside a request, and refused every administrator as if they lacked the permission. An instance that composes through `composeApp` changes nothing. Code that builds these itself passes `permissionChecker: containerPermissionChecker(container)`, from `@endora-commerce/platform/composition`:

  - `new FormRegistry({ permissionChecker })` and `createSchemaExtensionReads({ permissionChecker, … })` throw when they are built without it;
  - a `FieldRuleCheckSource` of your own must carry `permissionChecker`;
  - registering a `fieldSlotHook` with `writePermissions` in a composition that mounts no form registry throws while the module registers, and a Command Bus that runs such a hook without a checker answers an error that names the hook's module, not `403 FIELD_WRITE_FORBIDDEN`.

  A checker that answers `undefined` because `admin_roles` is off still refuses a guarded write and leaves out a guarded read (#2202).

  `composeModuleForTest` asks the test's own container, so a test that supplies `permissionService` in `values` gets its answer.

- 8b10357: `teardownTestServer` waits for the event handlers a test left running before it disposes the container, as `composition.dispose()` does, for at most 10 seconds. A handler that failed after its file had ended could end the whole run with vitest's `EnvironmentTeardownError`.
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
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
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
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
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
- Updated dependencies [e14e252]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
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
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies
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
- Updated dependencies [88e2273]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [fa139d3]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [b51913d]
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
- Updated dependencies [930e959]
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
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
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
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [38a4e8b]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0

## 0.117.0

### Patch Changes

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
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0

## 0.116.0

### Patch Changes

- f3c2d7c: Channel-membership governors (`specs/202-product-visibility-rules/` research R-10). A module may contribute a governor for the channels whose membership it decides — it resolves `salesChannelMembershipGovernors` from a boot hook and calls `register({ moduleId, entityTypes, governs(em, channelId) })`, which returns an opaque write token; the registry is sealed after boot, one governor per module id, and a governor of a switched-off module governs nothing. `SalesChannelMembershipPort` mutations gain the optional `onGoverned: 'skip' | 'refuse'` (default `skip`), `governorToken` and `source` options and report `skippedGovernedChannelIds`: a pair on a governed channel is skipped, refused with the new `409 CHANNEL_MEMBERSHIP_GOVERNED` (declared by `sales_channels`, translated, naming the rule), or written only with the governing token, which alone also records `source` in the membership audit row. The at-least-one-channel floor is waived only for a token write and for a request that named a governed channel which was skipped; a fallback onto a governed default is no fallback. With no governor registered every mutation behaves as before. Both composition roots compose and seal the registry, and contribute only a frozen register-only facade, so `seal`, `tokenModule` and `governing` are not reachable from the container.
- 2858fe7: An audit-log entry written while handling a request that identifies nobody — no session and no API key — no longer records the IP address or the user agent, unless its object type is one a composed module declares to keep them.

  - `CommandBus.run` leaves `ipAddress` and `userAgent` null on an entry with no actor written in such a request, or outside any request, unless the entry's `objectType` is in the composed manifests' `keepNetworkDetailsObjectTypes`. The anonymous storefront flows are covered: `organization.register` and the entries written with it, `organization.email_verified` with the `customer_account.email_verified` it runs, and the other public ones. A request made with a session or an API key, an unbound one included, behaves as before. `requestId` is recorded as before.
  - `recordAuditFromContext` follows the same rule and reads no manifest, so in such a request it leaves both null for every object type, an `ipAddress` the caller passes included.
  - `ModuleManifest` (`@endora-commerce/contracts`) gains an optional `keepNetworkDetailsObjectTypes`, a list of audit object types. `@endora-commerce/mod-admin-users` lists `admin_user`. List only the object type of a platform-global principal, never a customer account, an Organization or a tenant's record.
  - `composeTestServer` (`@endora-commerce/test-kit`) composes its Command Bus with the list, as `composeApp` does.
  - The `@endora-commerce/mod-audit-logs` module page describes the rule.

  Entries recorded before the upgrade are unchanged; no migration, no setting. To find the address of such an entry, join its `requestId` to the request log.

- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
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
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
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
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [2b95124]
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
  - @endora-commerce/platform@0.116.0

## 0.115.0

### Minor Changes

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

- 844253e: The test server composes the settings reader with `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS`, as the production composition does, so a test can read a secret setting written under a previous key.
- Updated dependencies [e8de3cb]
- Updated dependencies [c1d7c84]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [9aa4a71]
- Updated dependencies [c2fd547]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [6aae166]
- Updated dependencies [227b229]
- Updated dependencies [8e24692]
- Updated dependencies [b259bef]
- Updated dependencies [898c25b]
- Updated dependencies [633dad8]
- Updated dependencies [8fba6df]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [28d99dc]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/platform@0.115.0

## 0.114.0

### Minor Changes

- 9ad3c39: New subpath `@endora-commerce/test-kit/policies` (`specs/188-policy-points/` FR-018):
  `evaluatePolicyPointForTest`, `expectPolicyParticipantConformance` (with and without the
  participant, failing on an invalid decision, a budget overrun, a write attempt, an undeclared reason
  code, an undeclared `chain` override and, given bundles, a missing en or pl reason label),
  `expectCommutativeCombine` and `sealedPolicyRegistry`. `composeTestServer` wires the policy registry
  as `composeApp` does and takes `policyOrder` and `policyParticipantGrants`.
- f6b8504: **`expectFieldSetWriters` holds a `derivedInput` writer** (`specs/193-admin-form-extensions/` issue #2080, D-300.79). The helper stays synchronous and never calls `run`.

  - `FieldSetWriterCase` gains an optional `derived: { sent, refuses }`. It is required for a writer registered `derivedInput: true`, and a case without it fails.
  - For such a writer the helper fails when the Command has no `fieldInput`, when `fieldInput.sent()` differs from `derived.sent` (a key omitted, a key outside the field set, or another value), or when `fieldInput.derive(derived.refuses)` does not throw. `derive` is called last, because it changes the Command.
  - Writers without the flag are checked as before. That a derived value reaches the projection's `after` and `changed` needs `run`, so the owner's Command test proves it.

- 5f692bf: **`sealedFormRegistry` answers field-rule checks and takes permissions** (`specs/193-admin-form-extensions/` WP-P2). Additive only.

  - The sealed registry exposes `fieldRuleCheck(action)`, the check the bus runs first in a writer's transaction, so a module's own test can hold its writers to a deployment's tightened rules without naming the host's `./composition`.
  - `permissionCodes` lists the codes a `writePermission` override may name, and `permissionChecker` answers a guarded write; without it a guarded write fails closed, as in a root with none.

- c57bfcf: **`composeTestServer` judges and enforces admin-read `readPermission` as `composeApp` does** (issue #2078).

  - The entity-extension loader registry is built with `permissions: entityExtensionPermissionsFrom(manifests)`, so the seal refuses an undeclared `readPermission`.
  - The registered `schemaExtensionReads` asks `readPermission` through `containerPermissionChecker(container)`.
  - The registry's new `columnReadPermissions` reader answers an empty list when the ORM recorded no column declarations, so the seal's `readPermission` check on D2 columns does not refuse a kit composition made without `mikroOrmConfigFrom` (D-300.69). The ORM the kit is handed is already open, so nothing can be recorded after it. `columnExtensions` still refuses, as before (D-300.23).

- 67727e7: `sealedBuyerSelfServiceCallGrants({ owners, calls })` on `@endora-commerce/test-kit/command-hooks`
  seals a caller-grant registry and hands out a caller's `grantOf(moduleId, action)` and an owner's
  `checkOf(action)` (issue #2207). `composeModuleForTest` takes it as
  `buyerSelfServiceCallGrantRegistry` and returns it; a module whose manifest lists
  `buyerSelfServiceCalls` needs one. `composeTestServer` seals it from the manifests as `composeApp`
  does.
- aa2ce81: `sealedBuyerSelfServiceGrants(declarations)` on `@endora-commerce/test-kit/command-hooks` seals a
  `BuyerSelfServiceGrantRegistry` for a unit test that runs a buyer's own Command on a bare
  `CommandBus`: hand `registry` to the bus as `buyerSelfServiceGrants` and `grantOf(action)` to the
  Command factory (issue #2172). `composeTestServer` builds and shares one registry as `composeApp`
  does. `composeModuleForTest` takes the module's manifest `buyerSelfServiceActions` on `module`,
  seals a registry from them unless the test passes `buyerSelfServiceGrantRegistry`, and returns it.
- 01c8a0b: `sealedErasureGrants(erasures)` on `@endora-commerce/test-kit/command-middleware` seals an
  `ErasureGrantRegistry` for a unit test that runs a declared erasure on a bare `CommandBus`: hand
  `registry` to the bus as `erasureGrants` and `grantOf(action)` to the Command factory (issue #2171).
  `composeTestServer` builds and shares one registry as `composeApp` does, and `composeModuleForTest`
  takes an optional `erasureGrantRegistry` and returns the one the module asked.

### Patch Changes

- 2ba9886: `expectHookableCommand` (from `@endora-commerce/test-kit/command-hooks`) compares the ref's `action`
  with the Command's hook key — its `hookAction` when set, else its `action` — the way the Command Bus
  looks hooks up (issue #1887). A Command whose `hookAction` the ref does not declare fails, and the
  message names both its hook action and its audit action. A Command without `hookAction` is checked
  exactly as before.
- 18549a1: **`composeTestServer` asks a `writePermission` as `composeApp` does** (issue #2103): its form registry is built with `permissionChecker: containerPermissionChecker(container)`, so an administrator who holds a field-set override's `writePermission`, or a `fieldSlotHook` slot's, writes the field, and one who lacks it is refused `403 FIELD_WRITE_FORBIDDEN`.
- 570ec9b: `composeTestServer` now judges only the recorded column declarations of the modules its composition composes (issue #2248).
  The ORM is configured once per process, from the process's `DEPLOYMENT`. A composition in that process that composes fewer
  modules, such as bare core beside the example deployment, previously had its side-table loader registry seal L6
  (`undeclared-read-permission`) against another deployment's column, whose permission comes from a manifest that composition
  leaves out. `composeApp` and the registry's rules are unchanged; in production the ORM and the composition resolve the
  same deployment.
- 061df61: Raises the floors of third-party runtime dependencies to the versions this release is built and
  tested against, and adapts the code that had to follow them. Nothing exported is removed or changed incompatibly, and no peer range
  moves.

  - `@endora-commerce/platform`: `@fastify/cookie` ^11.1.5, `@fastify/cors` ^11.4.3,
    `@fastify/helmet` ^13.2.0, `@fastify/type-provider-zod` ^1.0.3, `argon2` ^0.45.2,
    `fastify-plugin` ^6.0.1, `pino` ^10.4.0, `pino-pretty` ^13.2.0. Stored password hashes are
    unaffected: `argon2` 0.45 writes and verifies the same `$argon2id$v=19$m=…,t=…,p=…` strings.
  - `@endora-commerce/contracts` and `@endora-commerce/llm-client`: `zod` ^4.6.7. Zod 4.4–4.6
    tightened some validators — `z.iso.datetime()` now requires seconds, and string length bounds
    count code points rather than UTF-16 units.
  - `@endora-commerce/cms-components`: every `@tiptap/*` dependency moves together to ^3.35.1, so
    the graph holds one `@tiptap/core`; `lucide-react` to ^1.82.0.
  - `@endora-commerce/admin-kit`: `ReferenceField` keeps its `id`, ARIA attributes and classes on
    `@tiptap/react` 3.35, whose `useEditor` re-applies its own options and dropped attributes set on
    the live editor — the field lost the `id` its `<label>` points at.
  - `@endora-commerce/test-kit`: `expectFieldSetMatchesSchemas` reads bounds and integer formats
    from a schema's checks (Zod 4.6 no longer writes them into `_zod.bag`) and treats a key with a
    `.default()` / `.prefault()` — `defaulted` from Zod 4.6 — as not required on create. It still
    reads schemas built with Zod 4.3–4.5.
  - `@endora-commerce/cms-components`, `@endora-commerce/page-builder-core` and
    `@endora-commerce/mod-i18n`: `RichContentEditorField`'s text box is named by the new field text
    `richText.editor` ("Text editor" / "Edytor tekstu") and marked `aria-multiline`. TipTap 3.35
    keeps the editor's `role="textbox"` where 3.31 dropped it on an options update, and a text box
    must have an accessible name.
  - `@endora-commerce/platform` (error envelope): a request body that is a union of shapes again
    names the failing field in `details[].path` (e.g. `lines` for one line past
    `REQUEST_LINE_ITEMS_MAX` on `POST /api/v1/returns`) instead of `''`. Zod 4.6 aborts a union
    branch on an oversized array, so every branch failed and the union reported itself; the envelope
    now answers with the one branch whose shape the request has, when exactly one failed only on
    values.

- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [1283e79]
- Updated dependencies [7f311d8]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ea46501]
- Updated dependencies [ad40d0c]
- Updated dependencies [ea46501]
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
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [18549a1]
- Updated dependencies [08c7034]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [abbb71e]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [56c9c78]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [202a350]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/platform@0.114.0

## 0.113.0

### Minor Changes

- 76b51f4: `composeTestServer` builds the side-table loader registry from the composed manifests' `extends`, hands it to `composeModules` and registers `entityExtensionReads`, exactly as `composeApp` does (`specs/187-side-table-extensions/` B1), so a module's `ctx.entityExtensionLoaders` and a host port's `include` work in a test composition.
- dae6119: **Breaking: MikroORM 7.** The platform and every module package now run on MikroORM 7.2.11
  (issue #1866). Their `@mikro-orm/core`, `@mikro-orm/postgresql` and `@mikro-orm/migrations` peers
  move from `^6` to `^7.2.11`, and every package that declares an entity gains a
  `@mikro-orm/decorators` `^7.2.11` peer: MikroORM 7 moved the entity decorators out of
  `@mikro-orm/core`, and the packages now import them from `@mikro-orm/decorators/legacy`. An instance
  raises its own `@mikro-orm/*` ranges to `^7.2.11` and adds `@mikro-orm/decorators` before upgrading;
  `docs/docs/upgrading-an-instance.md#mikro-orm-7` lists the API changes for an instance's own code.

  No migration comes with the switch, the migration history is read as before, and the platform's ORM
  configuration keeps MikroORM 6's `joined` loading, `forceUtcTimezone: false` and late `onCreate`
  hooks, so queries send the statements they sent on 6.

- d47ec87: New subpath `@endora-commerce/test-kit/command-middleware` (`specs/189-command-middleware/`, issue #1840): `sealedCommandMiddlewareRegistry` seals a real `CommandMiddlewareRegistry` the way composition does, for a unit test that runs Commands on a real `CommandBus` with `{ middleware }`; `recordingCommandMiddleware` records what an `admit` and an `observe` were handed; `expectCommandMiddleware(manifest, entries, { origin })` fails with composition's own message when a declaration and a registration disagree or a phase is not allowed for the origin; `expectDeclaredRefusal(error, manifest)` fails unless a refusal's code is one the manifest declares. `composeTestServer` wires the middleware registry exactly as `composeApp` does and accepts `commandMiddlewareOrder`.
- 6cc31b6: `@endora-commerce/test-kit/merge` adds `createMemoryMergeWorld` (issue #1907,
  `specs/192-organization-merge/`): an in-memory EntityManager and Command Bus a module package's
  co-located test runs its merge participant's own Command in, so `expectMergeParticipant` can be
  used without a database. The bus records one audit entry per Command and rolls every table back
  when the Command throws; `injectFailure` makes the next `flush` throw.
- 9c4ffea: New `@endora-commerce/test-kit/merge` subpath with `expectMergeParticipant`, the merge-participant
  conformance helper (issue #1907, `specs/192-organization-merge/` `contracts/merge-participant.md` §3):
  preview counts equal the rows moved, batches stay within their size, a second run moves and changes
  nothing, an injected failure rolls back whole, no event is dispatched, and every audit entry carries
  the merge id. `composeTestServer` now composes the record merge as `composeApp` does and registers
  `recordMergeService` and `recordMergeRuntime`.
- 7150080: `composeTestServer` passes the side-table loader registry to `schemaExtensionReads` and the column declarations to the loader registry, as `composeApp` does (`specs/193-admin-form-extensions/` FR-015), so an `adminReads` loader is served on a host's `?extensions=` read in a test composition and `loader-and-columns-on-one-host` is refused there too. The column reader it hands the loader registry is the platform's `recordedSchemaExtensions`, so an `adminReads` loader in a composition whose ORM did not record its column declarations is refused, naming the ordering (D-300.23).
- 8b80bd6: `@endora-commerce/test-kit/command-hooks`: `sealedCommandHookRegistry` takes an optional `buyerSelfServiceActions`, the owners' manifest lists (`specs/193-admin-form-extensions/` D-300.10). An owner whose Command sets `buyerSelfService` can then run it on a real `CommandBus` in a unit test, because the bus refuses the flag on an undeclared action. `@endora-commerce/test-kit/forms`: `expectFieldSetMatchesSchemas` reads a key a write schema refuses outright (`z.never()`, as a PATCH refusing a field only the create sets) as not carried by that schema. It no longer reports it as a type mismatch.

  `@endora-commerce/test-kit/module`: `composeModuleForTest` mounts a form registry (D-300.30). It takes an optional `formRegistry`; when none is passed it creates an unsealed `FormRegistry`. It exposes the registry as `ComposedModule.formRegistry`. A module whose `registerModule` calls `ctx.fieldSets` or `ctx.fieldFormats` now composes here as it does in a real root, and the test may seal the registry to read the field-rule check.

- c947da0: `sealedFormRegistry(input)` on `@endora-commerce/test-kit/forms` (`specs/193-admin-form-extensions/` WP-L1): a form registry sealed over the given field sets, admin forms, overrides, origins and optional writers, as `composeModules` seals the root's. A module's own test asks it what the module asks of `formRegistry` — `validateLayout`, `layoutForms`, `layoutForm`, `layoutRekeys`, `bumpLayoutGeneration` — and for `effectiveForms()`, without naming the host's `./composition`. It throws what composition would throw. New types: `SealedFormRegistryInput`, `SealedFormRegistry`.
- de08084: **`expectFieldSetMatchesSchemas` reads a host whose keys are not its wire names** (`specs/193-admin-form-extensions/` WP-P1). A third argument, `{ paths: { create?, update? } }` (`FieldSetSchemaPaths`, `FieldSetMatchOptions`), names the dotted member a schema carries a key under (`categories` → `categoryIds`, `attributeValues.*` → `attributes.*`); a path for a key the field set does not declare is reported.

  The schemas are read through more wrappers: a pipe whose input does not type the value (`z.preprocess`, a `z.unknown()` pre-check) is read at its output; a union holds the declared type when one of its members does, and that member's bounds and options are compared (a scoped write, `null | { inherit: true } | value`); and a member the schema leaves untyped (`z.unknown()`) is held to nothing.

  **Required on create now means "the create must carry a value"**: a key that is nullable, an array with no minimum, and a family member are not required. A declaration that said `required: true` over a nullable create member, or an array without `.min(1)`, is now reported; one that said `required: false` over them, which was reported before, now passes.

- 342dd77: `@endora-commerce/test-kit/forms` gains `expectFieldSetWriters(registration, commandsByAction)` (`specs/193-admin-form-extensions/` T028): every writer of a field set has a Command in the owner's tests (or `{ skip: '<reason>' }`), the Command is that action's and supplies `hookData`, and the writer's projection returns every key it lists in `writes` — in `after`, and in `before` or `changed` on an update; a scoped writer projects one entry per saved scope. `composeTestServer` builds and seals the form registry as `composeApp` does, and takes the deployment's `formOverrideGrants`.
- 5fc1ce7: New subpath `@endora-commerce/test-kit/forms` with `expectFieldSetMatchesSchemas(set, { create, update })` (issue #2006, `specs/193-admin-form-extensions/` FR-003). It fails, listing every disagreement, unless each field of a `defineFieldSet` declaration is carried by the host's create or update Zod schema with the declared value type, core bounds and enum options, and is required in the create schema exactly when the declaration says so. The schemas are read structurally, so the kit takes no `zod` dependency.

### Patch Changes

- 91d2975: `composeTestServer` holds the declared side tables to the database after it opens the ORM, as `composeApp` does (issue #1834, `specs/187-side-table-extensions/`): one catalog query, read-only, refusing the composition with `EntityExtensionDriftError` when a declared side table is missing, unkeyed or does not cascade, and logging an undeclared or unowned one at `warn`.
- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [8f34079]
- Updated dependencies [4ec838b]
- Updated dependencies [223cec6]
- Updated dependencies [9ba6c77]
- Updated dependencies [0de7d8b]
- Updated dependencies [9f8567e]
- Updated dependencies [dae6119]
- Updated dependencies [dae6119]
- Updated dependencies [8c4cf3b]
- Updated dependencies [abf09ea]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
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
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [7150080]
- Updated dependencies [a610930]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [c197958]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/platform@0.113.0

## 0.112.0

### Patch Changes

- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [1042e2a]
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
- Updated dependencies [f74fe34]
- Updated dependencies [19eb7c0]
- Updated dependencies [0fbf186]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0

## 0.111.0

### Minor Changes

- 27679b3: **`@endora-commerce/test-kit/module`** (issue #1072): `composeModuleForTest({ module: { id, version?, registerModule }, values? })` composes one module the way a composition root does, with no server and no database. It creates a root container, registers the supplied values (and the handle's `eventBus`), and runs the module's `registerModule` against a fresh context and registration sink. It returns `{ container, context, registrations, eventBus, registryCache, dispose }`. `registryCache.setEnabled(ids)` sets the presence that the module's subscriptions and ports are gated on. `dispose()` unsubscribes the module and leaves nothing enabled. Module packages' own unit tests use it instead of the host-internal `@endora-commerce/platform/composition` subpath. The platform primitives it is built from are not re-exported.
- cbea900: **`@endora-commerce/test-kit/module`** adds request-scope helpers (issue #1072). `installRequestScope(app, { buildTenantContext })` mounts the platform's real per-request scope hook on a test's own Fastify app, so that every handler runs inside the tenant context the mapping derives for its request. A rejected mapping fails the request. `tenantFor(actor, adminScope?)` returns the tenant context the platform derives for a customer, admin or API-key actor. `systemTenant(reason?)` returns the system context, and its reason defaults to `test`. The actor and admin-scope types are exported as `TestTenantActor` and `TestAdminScope`. The platform primitives behind these helpers are not re-exported.
- 3f95d1c: **`@endora-commerce/test-kit/command-hooks`** (`specs/176-command-hooks-outbox/` T027, T036): `expectHookableCommand(command, ref, { result?, sentinels? })` fails a Command declared hookable that does not match its ref or supplies no `hookData` / `outboxData` for its declared phases, and — given a result — outbox data that is not scalars or arrays of scalars or that carries a sentinel. `recordingCommandHooks()` builds recording `beforeCommit` entries for a fixture hook module, and `sealedCommandHookRegistry(...)` seals a registry the way `composeModules` does, for a unit test running a Command on a real `CommandBus` with `{ hooks }`. `composeTestServer` wires the registry as `composeApp` does and takes `commandHookOrder`.
- 27834f3: **The outbox, in the shared test server** (`specs/176-command-hooks-outbox/` P3).

  - `composeTestServer` builds the outbox wake-up on its Redis and hands it to the `CommandBus`, as `composeApp` does; no worker consumes it, so a test drives the drain itself. `TestServerHandle` gains `closeOutboxWake`, which `teardownTestServer` calls before the Redis connection goes.
  - `expectHookableCommand` now holds outbox data to the bus's own guard (`outboxDataViolations`): a string with whitespace or an `@` in it or longer than 128 characters now fails, as a nested object already did.

- 26a6224: Issue #470 — a new `./audit` subpath with `expectNoAuditValues(entries, sentinels)` and `findAuditValues(entries, sentinels)`, the sentinel assertion of the audit-state rule (D-288): for a tenant-scoped record the platform audit log carries names and structure, never values.

  - `expectNoAuditValues` fails with a `node:assert` `AssertionError` that lists every place a sentinel appears in `stateBefore` / `stateAfter` (or `before` / `after`): at any depth, as an object key, in another case, or a number written as a decimal string.
  - It also fails when it is given no entry, so a Command that skipped its audit cannot pass, and it refuses an empty sentinel list or an empty string sentinel.
  - No new dependency: the helper uses `node:assert` only and needs no test runner.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- a365cc3: `composeTestServer` mirrors `composeApp` for declared extension columns (`specs/178-extensible-columns/`): it verifies the declarations against the database right after opening the ORM (no statement when nothing is declared) and registers `schemaExtensionReads`, so a host route's `?extensions=` resolves in a test composition as it does in production.
- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [644739b]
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
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [a2d306f]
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
- Updated dependencies [1acf873]
- Updated dependencies [edf46c9]
- Updated dependencies [ef656f9]
- Updated dependencies [71ec1f8]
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
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0

## 0.110.0

### Patch Changes

- 58a1632: `composeTestServer` registers `auditRedactionService` beside `auditLogService`, as `composeApp` does, so a composed test server runs the customers retention sweep's audit redaction (issue #844).
- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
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
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [d46d414]
- Updated dependencies [73e2eec]
- Updated dependencies [29d7e90]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [e46d233]
- Updated dependencies [58a1632]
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
- Updated dependencies [6d1d284]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/platform@0.110.0

## 0.109.0

### Patch Changes

- 302e5ce: A price-sorted or price-filtered catalogue cursor no longer reveals anything about a product the
  viewer may not see (issue #497). Such a cursor was base64 of JSON. A page cut by its scan budget
  continues from where its scan stopped, which can be a product hidden from the viewer, and under a
  price sort that position held the product's resolved price and id; a full page ended on its last
  card, whose price the viewer's display mode may withhold while the price order still ranks it.

  - **`@endora-commerce/mod-catalog`.** Every cursor the price walks issue —
    `GET /api/v1/catalog/products` and the external catalogue API with `sort=price`, `sort=-price`,
    or `minPrice` / `maxPrice` under another sort — is sealed: it decodes to nothing and cannot be
    altered or forged. Paging is unchanged: a budget-cut page is still short or empty with
    `hasMore: true`, the walk still moves forward, and it still meets every product it shows once.
    The module now resolves the container value `cursorSeal` (`CatalogCradle.cursorSeal`), and
    `CatalogQueryService` takes it as a new last constructor argument; a price walk without it
    throws. The default listing's cursor is unchanged.
  - **Cursors in flight.** A price-walk cursor of the old, readable format — a storefront link held
    across the upgrade — no longer continues the walk: it is discarded like any cursor that does not
    parse, and the listing answers its first page (`200`, not `400`). So does a cursor that was
    altered, and every price-walk cursor issued before the instance's `SESSION_COOKIE_SECRET` changes.
  - **`@endora-commerce/platform`.** New `createCursorSeal(secret)` on `./composition`: AES-256-GCM
    from `node:crypto`, its keys derived with HKDF from the secret, the purpose bound as additional
    data, the plaintext padded to 128-byte blocks so a token's length does not follow an amount's
    digits. Deterministic (a synthetic IV, an HMAC of purpose and payload): one position seals to
    one token, so a storefront's next-page link stays one URL a cache and a crawler can reuse.
    `composeApp` registers `cursorSeal: createCursorSeal(process.env.SESSION_COOKIE_SECRET)`; no new
    environment input. The key is derived on first use, so a composition without a session
    key is not refused, and a seal or an open without one throws.
  - **`@endora-commerce/test-kit`.** `composeTestServer` registers a `cursorSeal` with a pinned test
    key; a harness's own `values.cursorSeal` overrides it.

- Updated dependencies [5d192d3]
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
- Updated dependencies [3ccf23b]
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [3ea1249]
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
- Updated dependencies [a166cfd]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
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
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/contracts@0.109.0

## 0.108.0

### Patch Changes

- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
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
- Updated dependencies [5bddd11]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0

## 0.107.0

### Patch Changes

- 248a9df: The composed test server hands its subscriber connection to the sales-channel kernel, so the
  access cache's cross-process announcement is received where a test arms pub/sub.
- Updated dependencies [fcf4d09]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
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
- Updated dependencies [4e82450]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/contracts@0.107.0
  - @endora-commerce/platform@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0

## 0.105.0

### Patch Changes

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [202f0d9]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [bdb823b]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0

## 0.104.0

### Patch Changes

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
  - @endora-commerce/platform@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/contracts@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [11c0962]
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/contracts@0.101.1

## 0.101.0

### Patch Changes

- 89b0de3: `vitest` is now an optional peer of `@endora-commerce/test-kit`. No file the package ships imports it — the kit is called from a vitest run, and only its own tests name the runner — but as a required peer pnpm installed it into every project that installed the kit and declared no runner, the temporary host of `endora install` included. There it brought `vite@8` and produced `unmet peer vite@^7.3.2: found 8.3.2` under `@endora-commerce/admin-shell`. A project that runs tests already declares `vitest` and is unaffected; one that relied on the kit to bring `vitest` in must now declare `vitest@^4.1.11` itself.
- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.11.5

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.11.4

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/platform@0.13.3

## 0.11.3

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/platform@0.13.2

## 0.11.2

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- 67dfca3: A composition now registers `processRunsWorkers: boolean`, the one module-agnostic answer to "does this process run queue consumers?". `composeApp` registers it above the modules from `BACKEND_ROLE` (`false` for `api`, `true` for `all`, `worker` or unset — the same value it acts on itself), and `composeTestServer` registers it `false` beside `redis` and `eventBus`, overridable through `options.values` like every other platform value.

  A module that starts queue consumers should read `processRunsWorkers` from its cradle rather than read `BACKEND_ROLE` itself or resolve a flag named after itself:

  ```ts
  // before
  const { pimErgonodeRunWorkers } = ctx.cradle<Cradle>();
  // or: process.env['BACKEND_ROLE'] !== 'api'
  // after
  const { processRunsWorkers } = ctx.cradle<Cradle>();
  ```

  The six module-named values `composeApp` registers — `pimErgonodeRunWorkers`, `pimAkeneoRunWorkers`, `pimPimcoreRunWorkers`, `pimUnopimRunWorkers`, `comarchXlRunWorkers` and `pimAkeneoPublicBaseUrl` — are unchanged and deprecated. Read `processRunsWorkers` instead of the five flags, and call `resolvePublicApiBaseUrl()` from `@endora-commerce/platform/kernel` instead of the base URL. They will be removed in a later breaking platform release.

- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [67dfca3]
- Updated dependencies [f89d305]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/platform@0.13.1

## 0.11.1

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [e67a074]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/platform@0.13.0

## 0.11.0

### Minor Changes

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

- 15af64a: `./support` publishes the entity index's type and its lookup, and names no module

  A server-bound test writes rows, and to write one it needs the entity class **the ORM
  registered** — not a structurally identical copy read out of a package's source, which is a class
  the ORM never discovered (D-160.6.1). A module package publishes one `entities` array and no
  entity class by name (D-168), so the class is picked out of that array by name.

  _Which_ modules are there is the one fact a package that may name none is forbidden to know
  (feature 109 R2.2, FR-001), which is why `backend/test/helpers/package-entities.ts` is
  permanently host-owned (`module-package-layout.md` R10's closing paragraph). So the kit carries
  the **shape** — `InstalledEntityIndex`, keyed by module id — and the **lookup** —
  `entityNamedIn(index, moduleId, name)` — and the population arrives as an argument, rendered by
  the host's own generator.

  The lookup delegates to the platform's own `entityNamed` rather than re-implementing it: two
  implementations of one lookup are two answers waiting to disagree about what a missing name
  does. What it adds is the module dimension, because "no such entity" has two causes with
  different remedies — the module is not installed, or the module publishes no such class — and a
  host that gets `Cannot read properties of undefined` for the first has been told nothing.

- cd7b1ee: `composeTestServer` registers the sales-channel kernel it composes

  It composed the kernel — it has to, the subscriber ordering depends on that happening above
  `composeModules` — and then registered none of the four names `compose-app.ts` registers out of
  the same object, nor the out-of-request channel resolver a channel-scoped settings read needs. So
  the kernel existed and nothing could resolve it: `inventory`'s channel-scoped stock read,
  `payment_methods`' and `delivery_methods`' auto-bind and every channel-bridge declaration each
  failed with `AwilixResolutionError` on their first call, in a composition that had booted cleanly.

  It stayed invisible in the monorepo because the reference harness registers all four itself,
  under a comment reading _"mirrors `compose-app.ts`"_ — the one caller that would have noticed had
  already worked around it. An out-of-tree host booting the published platform through the kit found
  them one failed boot at a time.

  `registerValues` overwrites and the harness contributes identical values, so that workaround stays
  correct while it is removed. A caller that wants a different answer for one of the five still says
  so in `contribute`, which runs after.

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0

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
  - @endora-commerce/platform@0.11.1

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

- Updated dependencies [c7b3512]
- Updated dependencies [c9a64de]
- Updated dependencies [0eeb9b5]
  - @endora-commerce/platform@0.11.0
  - @endora-commerce/contracts@0.11.0

## 0.9.1

### Patch Changes

- 0ebc202: Two handles a composed test platform never gave back — a Redis connection nobody opened on purpose,
  and a five-minute `setInterval` whose `close()` nothing ever called. Together they were ending every
  `test:backend` shard.

  **Why two forgotten handles are worth 1.2 GB.** A libuv handle is a GC root, so everything its
  callback closes over is _live data_, not garbage. The `ksef` sweep's callback closes over that
  module's options, whose `auditLogService` holds the harness's entity-manager factory, which closes
  over the composition — every module entry, every module namespace, and therefore that test file's
  entire transformed module graph. The backend suite composes a whole platform **per test file** in
  one shared fork, so one uncleared timer per composition is one retained platform per test file.

  **`@endora-commerce/mod-ksef` — the reconcile sweep is disposed with its registration.**
  `ksefModule` has always returned a `close()` that clears the `setInterval` and drains the queue and
  worker; the container registration declared no `.disposer`, so `container.dispose()` walked past it.
  A heap snapshot taken after twelve compose/teardown cycles held twelve live `Timeout` objects,
  every one of them created by this plugin.

  **`@endora-commerce/test-kit` — the subscriber client is opened only when it is armed.**
  `composeTestServer` opened a second `ioredis` client on **every** composition so that
  `exercisePubSub` could choose between it and an inert stub, but handed it to `teardownTestServer`
  only when the option was set — which nearly no test sets. It is now created only when it will be
  subscribed to, which is also the shape that survives a teardown path throwing before it reaches a
  disconnect.

  **Measured, shard 1 of five, one process, `--max-old-space-size=2048`, post-GC live set after each
  test file:**

  | at file | neither repair                               | `ksef` only | both       |
  | ------- | -------------------------------------------- | ----------- | ---------- |
  | 16      | 634 MB                                       | 581 MB      | 582 MB     |
  | 46      | 980 MB                                       | 591 MB      | 640 MB     |
  | 76      | 1424 MB                                      | 587 MB      | 686 MB     |
  | 106     | **1914 MB**                                  | **728 MB**  | **728 MB** |
  | 297     | fork dead at 110 of 300; 190 files never ran | 723 MB      | 723 MB     |

  1914 MB at file 106 is the 93%-of-cap reading CI reported after that same file.

  **The attribution, since the two are shipped together:** the `ksef` disposer is the whole of the
  heap repair — a run with it and without the test-kit change is identical to the one with both, to
  0.8 MB at file 106. The test-kit change is a connection leak repaired on its own terms: it is worth
  one ioredis client and one socket per composition, which is what the new `TCPWRAP` assertion
  catches and what a developer's long-lived local Redis notices before the heap does.

  `backend/test/integration/kernel/heap-ceiling.test.ts` now brackets three composition cycles with
  `async_hooks` and refuses a surviving `Timeout` or `TCPWRAP`, which is the assertion the existing
  post-GC heap measurement in that file cannot make: a handle's graph is legitimately live, so it
  reads as retention rather than as a leak.

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0

## 0.9.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [e6f053a]
- Updated dependencies [6c8d958]
- Updated dependencies [30430d1]
- Updated dependencies [6bd9ae9]
- Updated dependencies [c1d281f]
- Updated dependencies [bd596a9]
- Updated dependencies [def780b]
- Updated dependencies [97f9233]
- Updated dependencies [8e86e55]
- Updated dependencies [2fe0b8d]
- Updated dependencies [ee80d6b]
- Updated dependencies [52c2bfd]
  - @endora-commerce/platform@0.9.0
  - @endora-commerce/contracts@0.9.0

## 0.8.0

### Minor Changes

- 7f9bd93: `composeTestServer` gains two options and one ordering guarantee, all three found by making
  this repository's own harness its first caller (feature 109, Phase 1c).

  `decorationOrder` is forwarded to `composeModules` unchanged. It is the wrapping order an
  instance declares for a name more than one module decorates (feature 107) — read from
  `backend/src/apps/<deployment>/divergence.ts` here and from wherever an instance keeps it
  elsewhere. It is **checked, never applied**: the composer emits in its own topological order
  and drains decorations once, and `AmbiguousDecorationError` names this field when the two
  disagree. It is an option rather than a fifth `PlatformComposition` member because that
  type's four members are what a composition cannot be built without, and an instance that
  declares no ambiguity resolution composes perfectly well.

  `scopedPlugins` mounts route plugins **after** the request-scope hook, where `plugins`
  mounts them before it. The scope sits in the middle of the chain rather than at its end, so
  there are two sides to it and a caller needs both: authentication has to be ahead of the
  hook, because the `TenantContext` is built out of the actor that hook resolves, and the
  sales-channel resolver has to be behind it, because it writes the resolved channel into the
  open scope and refuses when there is none. Production's own root has had exactly this shape
  all along — `authModulePlugin`, `tenantContextModulePlugin`, `salesChannels.plugin`. With
  one slot, every request through a kit-composed server carrying that resolver answered
  `500 No request scope is open`.

  Both arrays are now read **after** the contribution window closes rather than before it, so
  a caller may push into either from inside `contribute`, where the value a plugin needs
  finally exists. That is a guarantee rather than a placement, and it is what lets a caller
  mount a plugin over a service the composed container only just produced.

  ```ts
  await composeTestServer({
    composition,
    decorationOrder: divergence.decorationOrder,
    plugins: [authenticate], // before the request scope
    scopedPlugins: laterPlugins, // after it; may be pushed to from `contribute`
  });
  ```

### Patch Changes

- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [eb01958]
- Updated dependencies [4eeb5cd]
- Updated dependencies [a6a9d30]
- Updated dependencies [016524f]
- Updated dependencies [fb2659a]
- Updated dependencies [9eb0cb6]
- Updated dependencies [7e80824]
- Updated dependencies [e1748da]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [6521134]
- Updated dependencies [089d2d4]
- Updated dependencies [e83be80]
- Updated dependencies [74a4797]
- Updated dependencies [9a5d4d2]
- Updated dependencies [a655909]
- Updated dependencies [1beac89]
- Updated dependencies [7fb0567]
- Updated dependencies [304f6d8]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [ec09593]
- Updated dependencies [dcface9]
- Updated dependencies [40e6e96]
- Updated dependencies [d321c67]
- Updated dependencies [03dec57]
- Updated dependencies [8249bb7]
- Updated dependencies [5ba2e97]
- Updated dependencies [0222f04]
- Updated dependencies [0ab2044]
  - @endora-commerce/contracts@0.8.0
  - @endora-commerce/platform@0.8.0

## 0.7.0

### Minor Changes

- fc0d289: New package: `@endora-commerce/test-kit`, the seam a server-bound test composes an Endora
  Commerce platform through. Three subpaths, and it declares **no module package** in any
  dependency field.

  `./server` — `composeTestServer(options)` takes a `PlatformComposition` and never builds
  one. Its four members are the four things only the caller knows: the module entries to
  compose, an ORM opener and closer, the loaded manifest registry, and the test-support
  contributions of exactly the modules being composed. Everything else it does is
  host-shaped and true of any platform — the container, the audit writer, the event and
  command buses, the two Redis clients, the settings and sales-channel kernels, one
  `composeModules` pass, one contribution window, the tenancy request-scope hook, one boot
  phase, `buildServer`, and `teardownTestServer` to take it all down again.

  ```ts
  import { composeTestServer, teardownTestServer } from '@endora-commerce/test-kit/server';

  const handle = await composeTestServer({
    composition: { modules, orm: { open, close }, manifests },
    buildTenantContext: async (request) => resolveTenantContext(actorOf(request)),
  });
  // handle.app.inject(...), handle.container.cradle.myService, handle.em()
  await teardownTestServer(handle);
  ```

  A composition whose `modules` lacks a module declaring `activation.nonDeactivatable` is
  refused by the platform's own `RequiredModuleAbsentError`, naming the module, the sentence
  its manifest gives and the remedy. The kit adds no second check and swallows nothing.

  `./database` — the per-invocation database lease (issue #189): one `vitest run` gets its
  own `create database … template` clone and its own Redis logical database, both released
  when the run ends and swept if it crashed. `BACKEND_TEST_ISOLATION=shared` and
  `BACKEND_TEST_KEEP_DATABASE=1` behave exactly as they always have. The two application
  facts are now the caller's: `identity`, the digest over its migration set, and
  `migrateTemplate`, the step that applies its schema.

  `./support` — `TestSupportContribution`, the four-member declaration a module package
  publishes at `./test-support`. `registrations` is applied today; `volatileTables` and
  `seed` are declared and not yet collected, so a module writes one declaration rather than
  two.

  Nothing here reads `process.env.DEPLOYMENT`, walks `node_modules` or reads a generated
  artefact: each of those is a fact about the caller's process, and a kit that answered them
  would answer them differently from the platform that composes for real.

### Patch Changes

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
- Updated dependencies [4db867c]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [cc9c2f4]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [3c8102e]
- Updated dependencies [4e964e0]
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
- Updated dependencies [1f4475e]
- Updated dependencies [ce1d197]
- Updated dependencies [028d8b4]
- Updated dependencies [81f4b08]
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [7f02d62]
- Updated dependencies [2cd9c14]
- Updated dependencies [aab1f32]
- Updated dependencies [764b379]
- Updated dependencies [bbf9258]
- Updated dependencies [0a2bbd4]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0
  - @endora-commerce/platform@0.7.0
