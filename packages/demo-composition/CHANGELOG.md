# @endora-commerce/demo-composition

## 0.118.1

### Patch Changes

- @endora-commerce/contracts@0.118.1
  - @endora-commerce/mod-admin-roles@0.118.1
  - @endora-commerce/mod-admin-users@0.118.1
  - @endora-commerce/mod-catalog@0.118.1
  - @endora-commerce/mod-credit-limits@0.118.1
  - @endora-commerce/mod-crm@0.118.1
  - @endora-commerce/mod-custom-fields@0.118.1
  - @endora-commerce/mod-customer-accounts@0.118.1
  - @endora-commerce/mod-filter-landing-pages@0.118.1
  - @endora-commerce/mod-inventory@0.118.1
  - @endora-commerce/mod-megamenu@0.118.1
  - @endora-commerce/mod-organizations@0.118.1
  - @endora-commerce/mod-price-lists@0.118.1
  - @endora-commerce/mod-projects@0.118.1
  - @endora-commerce/mod-tasks@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- a5afebc: `demo reset` removes the files of the demo organization's return-case attachments and unclaimed uploads from object storage, after its transaction has committed. The report says how many files were removed and names each one it could not remove, with the reason. A demo composition may return `storedFiles` in its result, naming the module and the port that remove them; `@endora-commerce/mod-returns` publishes `returnStoredFilePort` for this.
- ef8991f: **Breaking.** The personal address book of `customers` is removed (release 2 of 2, issue #762). Every customer has one address book, their Organization's, served by `organizations` at `/api/v1/organizations/mine/addresses`.

  - `@endora-commerce/contracts`: `customerAddressSchema`, the type `CustomerAddress`, `CUSTOMER_ADDRESS_AUDIT_KEEP_KEYS` and the error code `CUSTOMER_ADDRESS_BOOK_RETIRED` are removed. `customerAddressBookSchema` is `{ organization }`: the `personal` key is gone. `updateCustomerDefaultsRequestSchema` is strict and holds only `paymentMethodId` and `deliveryMethodId`, so a body with `billingAddressId`, `shippingAddressId` or any other key fails to parse.
  - `@endora-commerce/mod-customers`: the migration `20261227T163343_customers_drop_customer_addresses` drops `customer_addresses`. It refuses while any live row is left, a row the release-1 job refused included, names both counts and the 0.118.0 upgrade note, and changes nothing. An instance older than 0.110.0 must first run one of 0.110.0 to 0.117.0 with `customers` switched on until the job has finished. The former `/api/v1/me/customer/addresses` routes and `POST /api/v1/admin/customers/:id/addresses` answer `404`. `GET /api/v1/admin/customers/:id/addresses` answers `{ organization }`. `PUT /api/v1/me/customer/defaults` with an address field answers `400 VALIDATION_FAILED`. The entity `CustomerAddress` is gone and `entities` is empty. At boot, a process that runs workers removes the `customers.address-book-retirement` queue from Redis. Audit entries about the removed rows stay readable.
  - `@endora-commerce/mod-orders` and `@endora-commerce/mod-quick-order`: the admin order-create page and the default-preferences panel read the customer's Organization book only.
  - `@endora-commerce/demo-composition`: the demo reset no longer deletes from `customer_addresses`.
  - `@endora-commerce/platform`: a comment only.

### Patch Changes

- 7dd0b76: `demo seed` creates one filter landing page on the default channel: red drills, at
  `/c/drills/czerwone` in Polish and `/c/drills/red` in English. `demo reset` removes it (#2977).
- 5eaf46a: The demo reset also removes the notes of the demo organisation's orders that were waiting to join a project, so it leaves none naming a deleted order.
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [fd7f6c7]
- Updated dependencies [611d440]
- Updated dependencies [d9a0e86]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
- Updated dependencies [8b66036]
- Updated dependencies [d7cffde]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [c2dba55]
- Updated dependencies [33cb9fd]
- Updated dependencies [c2dba55]
- Updated dependencies [33cb9fd]
- Updated dependencies [4b0fc24]
- Updated dependencies [6231a3e]
- Updated dependencies [b327980]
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
- Updated dependencies [398949f]
- Updated dependencies [d7c3468]
- Updated dependencies [c8374ea]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
- Updated dependencies [6d038b3]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [19515e3]
- Updated dependencies [e30029c]
- Updated dependencies [f91e9f7]
- Updated dependencies [0b1b3c4]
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
- Updated dependencies [afb6d87]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [d8e42da]
- Updated dependencies [384e954]
- Updated dependencies [f469633]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [b2e0ea8]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [ca6dc79]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [9559883]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [50661cf]
- Updated dependencies [ce0a634]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [262ffe8]
- Updated dependencies [40c6236]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [79e93a5]
- Updated dependencies [4ada2f5]
- Updated dependencies [4ada2f5]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [63ae3c6]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies [fb771c8]
- Updated dependencies
- Updated dependencies [42903d7]
- Updated dependencies [93983c2]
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
- Updated dependencies [d7d5ae9]
- Updated dependencies [899b3f0]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [a0c64ca]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [8de0da1]
- Updated dependencies [1e85c62]
- Updated dependencies [8d3f1fe]
- Updated dependencies [d1d97bb]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [20005b5]
- Updated dependencies [20afdcc]
- Updated dependencies [20afdcc]
- Updated dependencies [69ae9c6]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [067c630]
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [659cd40]
- Updated dependencies [3ebfc70]
- Updated dependencies [a3e3b4d]
- Updated dependencies [6a3a378]
- Updated dependencies [442f3fd]
- Updated dependencies [f0dc4a9]
- Updated dependencies [ae21e58]
- Updated dependencies [da2268d]
- Updated dependencies [9af5841]
- Updated dependencies [1db1070]
- Updated dependencies [29045af]
- Updated dependencies [4196b7b]
- Updated dependencies [9045a60]
- Updated dependencies [00f2d65]
- Updated dependencies [c3f2714]
- Updated dependencies [921c262]
- Updated dependencies [8ec73a1]
- Updated dependencies [8ec73a1]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [711c615]
- Updated dependencies [711c615]
- Updated dependencies [8a70dbb]
- Updated dependencies [09b04bd]
- Updated dependencies [f929574]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [474bb84]
- Updated dependencies [1db4c9b]
- Updated dependencies [1db4c9b]
- Updated dependencies [32ea4ec]
- Updated dependencies [b7210f3]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [b8d8df5]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [dee4662]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [88e2273]
- Updated dependencies [88e2273]
- Updated dependencies [88e2273]
- Updated dependencies [88e2273]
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
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [ef69b26]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [146e19c]
- Updated dependencies [92cb2cd]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [d27354f]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [781d05c]
- Updated dependencies [eac2002]
- Updated dependencies [79a5373]
- Updated dependencies [79a5373]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [abc224b]
- Updated dependencies [d2fc964]
- Updated dependencies [224d6c3]
- Updated dependencies [b641544]
- Updated dependencies [69e57c0]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [6a98820]
- Updated dependencies [04c84fe]
- Updated dependencies [853d460]
- Updated dependencies [efe9127]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [88be8e6]
- Updated dependencies [26f2f4d]
- Updated dependencies [3e7d693]
- Updated dependencies [0df88b9]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [07ee6ed]
- Updated dependencies [2058b59]
- Updated dependencies [28c2b68]
- Updated dependencies [dd161dd]
- Updated dependencies [c73fc55]
- Updated dependencies [dd161dd]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
- Updated dependencies [9031b0e]
- Updated dependencies [5f08c88]
- Updated dependencies [15656a5]
- Updated dependencies [2fae849]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
- Updated dependencies [7069578]
- Updated dependencies [7069578]
- Updated dependencies [f4d4643]
- Updated dependencies [95235a7]
- Updated dependencies [f4d4643]
- Updated dependencies [59253be]
- Updated dependencies [e72f6ed]
- Updated dependencies [aab0283]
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
- Updated dependencies [94684fb]
- Updated dependencies [760094a]
- Updated dependencies [760094a]
- Updated dependencies [8120aea]
- Updated dependencies [343da23]
- Updated dependencies [343da23]
- Updated dependencies [d8c11f4]
- Updated dependencies [325e04d]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [8b10357]
- Updated dependencies [c99c368]
- Updated dependencies [f168d4f]
- Updated dependencies [7859271]
- Updated dependencies [4986978]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [1ac6ec7]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [7b2cbb3]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [1eebf22]
- Updated dependencies [cc95d45]
- Updated dependencies [ecf1624]
- Updated dependencies [cac7c8f]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [850f583]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [577a43f]
- Updated dependencies [04c3b75]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [b29438e]
- Updated dependencies [38a4e8b]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
- Updated dependencies [25b730c]
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/mod-organizations@0.118.0
  - @endora-commerce/platform@0.118.0
  - @endora-commerce/mod-crm@0.118.0
  - @endora-commerce/mod-projects@0.118.0
  - @endora-commerce/mod-catalog@0.118.0
  - @endora-commerce/mod-custom-fields@0.118.0
  - @endora-commerce/mod-tasks@0.118.0
  - @endora-commerce/mod-customer-accounts@0.118.0
  - @endora-commerce/mod-megamenu@0.118.0
  - @endora-commerce/mod-price-lists@0.118.0
  - @endora-commerce/mod-filter-landing-pages@0.118.0
  - @endora-commerce/mod-credit-limits@0.118.0
  - @endora-commerce/mod-admin-users@0.118.0
  - @endora-commerce/mod-inventory@0.118.0
  - @endora-commerce/mod-admin-roles@0.118.0

## 0.117.0

### Patch Changes

- 1b29a77: **Breaking.** A sales channel with category assignments now shows only the categories assigned to it. A category is shown on such a channel when it and every one of its ancestors are assigned there. A channel with no category assignments still shows every category.

  - `@endora-commerce/contracts`: `CatalogCategoryReadPort.servedOnChannel(categoryIds, channelId)` answers which of the given categories a channel shows: live, active, every ancestor active, and assigned under the rule above. A channel id that names no channel shows nothing. **It is a new required method**: an implementation of `CatalogCategoryReadPort`, and a test double of it, must add it.
  - `@endora-commerce/mod-catalog`: the storefront category tree (also served by `GET /api/v1/external/catalog/categories`), the category page content, the `/c/` key resolve, the listing's `filter[category]` and its facets, the categories named on product cards and on the product page all follow the rule. A category the channel does not show answers `404 CATEGORY_NOT_FOUND`, and narrows a listing to nothing. The tree and content reads accept a `channel` query parameter and refuse one that differs from the channel the request resolved to. A child category created in the admin or by the bulk import copies its parent's channel assignments, and a root category keeps the binding to the default channel. On upgrade, a migration assigns every live category that is on no sales channel to the system-default channel; a category already on another channel is left where it is. A change to a category's channel assignment flushes the cached category reads.
  - `@endora-commerce/demo-composition`: the demo category tree is assigned to the system-default channel, as its products are, and those assignments are withdrawn on reset.

- Updated dependencies [9719001]
- Updated dependencies [3cc73e1]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [5651d98]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [0ff5a26]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [648a6cb]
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
- Updated dependencies [d992447]
- Updated dependencies [ff50402]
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
- Updated dependencies [b9fe607]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [6d8d995]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [4efdd33]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [d949c40]
- Updated dependencies [9225636]
- Updated dependencies [a0e2094]
- Updated dependencies [3bf88ff]
- Updated dependencies [3bff709]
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
- Updated dependencies [7921c67]
- Updated dependencies [beae4b4]
- Updated dependencies [bc2c4c7]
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
- Updated dependencies [2dd069e]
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
- Updated dependencies [0d34baf]
- Updated dependencies [738cd2a]
- Updated dependencies [e36b1ea]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [667c673]
- Updated dependencies [8f788d0]
- Updated dependencies [7243536]
- Updated dependencies [c4331bf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [492b4e1]
- Updated dependencies [3319453]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [ba3cd2c]
- Updated dependencies [fcd94c2]
- Updated dependencies [1ed2f6f]
- Updated dependencies [ea9bc8c]
- Updated dependencies [28f1de2]
- Updated dependencies [302800b]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [4ad6af7]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [6916ca9]
- Updated dependencies [2602687]
- Updated dependencies [2602687]
- Updated dependencies [86bf545]
- Updated dependencies [34e7023]
- Updated dependencies [aabae67]
- Updated dependencies [6dc6599]
- Updated dependencies [f86a738]
- Updated dependencies [923fd56]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [6c2c49f]
- Updated dependencies [7f9317e]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [a1f84dc]
- Updated dependencies [1b2239d]
- Updated dependencies [e61fc6a]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [6c40cb0]
- Updated dependencies [7978be2]
- Updated dependencies [65b4002]
- Updated dependencies [9bf9ca8]
- Updated dependencies [9009599]
- Updated dependencies [1a96c2f]
- Updated dependencies [1a96c2f]
- Updated dependencies [99fc3b1]
  - @endora-commerce/mod-catalog@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/mod-customer-accounts@0.117.0
  - @endora-commerce/mod-crm@0.117.0
  - @endora-commerce/mod-inventory@0.117.0
  - @endora-commerce/mod-projects@0.117.0
  - @endora-commerce/mod-price-lists@0.117.0
  - @endora-commerce/mod-megamenu@0.117.0
  - @endora-commerce/mod-organizations@0.117.0
  - @endora-commerce/mod-tasks@0.117.0
  - @endora-commerce/mod-admin-roles@0.117.0
  - @endora-commerce/mod-admin-users@0.117.0
  - @endora-commerce/mod-credit-limits@0.117.0
  - @endora-commerce/mod-custom-fields@0.117.0

## 0.116.0

### Patch Changes

- 757733f: Issue #2700 — `demo reset` now deletes the demo organization's unclaimed return uploads (rows with no case and an expiry) together with its return cases, and reports the attachment files it leaves in object storage. Before the attachment rows are deleted it counts their stored files per storage backend and key prefix (`returns/<organizationId>/`, `returns/guest/`), leaving out rows with no stored file and legacy rows linked to a media-library asset, and the report line for the return cases names each backend, prefix and count, with how many of them were unclaimed uploads. No file is deleted; the delete order is unchanged.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [37645e9]
- Updated dependencies [37645e9]
- Updated dependencies [37645e9]
- Updated dependencies [de3f5b0]
- Updated dependencies [9e65edd]
- Updated dependencies [00347c3]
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
- Updated dependencies [341a28b]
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
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [530ef9e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [23468de]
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
- Updated dependencies [42985ed]
- Updated dependencies [6c3cf75]
- Updated dependencies [b1ee0f1]
- Updated dependencies [95198d9]
- Updated dependencies [cf6a91c]
- Updated dependencies [0cd4830]
- Updated dependencies [a883e95]
- Updated dependencies [fa423aa]
- Updated dependencies [c379399]
- Updated dependencies [02e07f4]
- Updated dependencies [be82eee]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [0f56129]
- Updated dependencies [642f348]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [70dd83d]
- Updated dependencies [70dd83d]
- Updated dependencies [2c3993f]
- Updated dependencies [70dd83d]
- Updated dependencies [70dd83d]
- Updated dependencies [6c659b1]
- Updated dependencies [bddf732]
- Updated dependencies [f89b2f9]
- Updated dependencies [7de9f52]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [89d44e7]
- Updated dependencies [fb935bf]
- Updated dependencies [198c3a0]
- Updated dependencies [b3c1651]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [db118d5]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [0e63690]
- Updated dependencies [45a16c0]
- Updated dependencies [c402498]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [ddf86ac]
- Updated dependencies [ddf86ac]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [18e5e64]
- Updated dependencies [89fe864]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [c17c7fb]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [3a298f2]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [e2d0873]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [21ff18d]
- Updated dependencies [b9484a2]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [b9484a2]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/mod-catalog@0.116.0
  - @endora-commerce/mod-admin-users@0.116.0
  - @endora-commerce/mod-admin-roles@0.116.0
  - @endora-commerce/mod-credit-limits@0.116.0
  - @endora-commerce/mod-price-lists@0.116.0
  - @endora-commerce/mod-megamenu@0.116.0
  - @endora-commerce/mod-crm@0.116.0
  - @endora-commerce/mod-projects@0.116.0
  - @endora-commerce/mod-tasks@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/mod-customer-accounts@0.116.0
  - @endora-commerce/mod-organizations@0.116.0
  - @endora-commerce/mod-inventory@0.116.0
  - @endora-commerce/mod-custom-fields@0.116.0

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

- Updated dependencies [ea0a637]
- Updated dependencies [36f5e83]
- Updated dependencies [e8de3cb]
- Updated dependencies [09a6cd6]
- Updated dependencies [c1d7c84]
- Updated dependencies [bfc56f5]
- Updated dependencies [bd6b5ee]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [00c9f87]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [9123465]
- Updated dependencies [9aa4a71]
- Updated dependencies [1451b5c]
- Updated dependencies [c2fd547]
- Updated dependencies [3df2817]
- Updated dependencies [307ea3c]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [658df71]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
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
- Updated dependencies [87fe1f4]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [5448b8a]
- Updated dependencies [1c7c958]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [46c651a]
- Updated dependencies [1ba5c50]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [445cb1b]
- Updated dependencies [aeb4dac]
- Updated dependencies [fe9af2b]
- Updated dependencies [edfc1fc]
- Updated dependencies [36d5e8b]
- Updated dependencies [9fa58f3]
- Updated dependencies [3519a41]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [299bc90]
- Updated dependencies [48b4f15]
- Updated dependencies [28d99dc]
- Updated dependencies [120680d]
- Updated dependencies [299bc90]
- Updated dependencies [50b79e4]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [918a53a]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [e051499]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [b375985]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [8a8845d]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [9b4c362]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
- Updated dependencies [744dcbd]
  - @endora-commerce/mod-catalog@0.115.0
  - @endora-commerce/mod-organizations@0.115.0
  - @endora-commerce/mod-customer-accounts@0.115.0
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/mod-crm@0.115.0
  - @endora-commerce/mod-projects@0.115.0
  - @endora-commerce/mod-tasks@0.115.0
  - @endora-commerce/mod-custom-fields@0.115.0
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/mod-megamenu@0.115.0
  - @endora-commerce/mod-admin-users@0.115.0
  - @endora-commerce/mod-admin-roles@0.115.0
  - @endora-commerce/mod-credit-limits@0.115.0
  - @endora-commerce/mod-inventory@0.115.0
  - @endora-commerce/mod-price-lists@0.115.0

## 0.114.0

### Patch Changes

- Updated dependencies [b01d481]
- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [e78df9b]
- Updated dependencies [5146a95]
- Updated dependencies [1ca6cce]
- Updated dependencies [7f60d3a]
- Updated dependencies [dfe5374]
- Updated dependencies [15c6465]
- Updated dependencies [1cd06ea]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [cc5256c]
- Updated dependencies [1283e79]
- Updated dependencies [7f311d8]
- Updated dependencies [e8f7a3c]
- Updated dependencies [e4ba192]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [b616b85]
- Updated dependencies [c0e77bc]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [8479525]
- Updated dependencies [ce0bb91]
- Updated dependencies [6c6e964]
- Updated dependencies [050bc81]
- Updated dependencies [438e82a]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [24d46c6]
- Updated dependencies [ea46501]
- Updated dependencies [ad40d0c]
- Updated dependencies [ea46501]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [2d472a3]
- Updated dependencies [20106cb]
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
- Updated dependencies [2dc4a1d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [8dc924e]
- Updated dependencies [57e97cc]
- Updated dependencies [57e97cc]
- Updated dependencies [57e97cc]
- Updated dependencies [1e5d7f1]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [888d4ce]
- Updated dependencies [18549a1]
- Updated dependencies [bccf2db]
- Updated dependencies [b98364f]
- Updated dependencies [08c7034]
- Updated dependencies [20bdec4]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [42f8f9c]
- Updated dependencies [abbb71e]
- Updated dependencies [6696879]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [3180880]
- Updated dependencies [c81921d]
- Updated dependencies [ed5a7a8]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [5e2bc7a]
- Updated dependencies [1762e6f]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [56c9c78]
- Updated dependencies [56c9c78]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [fd8aede]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [5473501]
- Updated dependencies [be2d2b9]
- Updated dependencies [e7df7d8]
- Updated dependencies [202a350]
- Updated dependencies [1337a7c]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [c984a29]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [87c2b36]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
- Updated dependencies [b869d54]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/mod-organizations@0.114.0
  - @endora-commerce/mod-customer-accounts@0.114.0
  - @endora-commerce/mod-catalog@0.114.0
  - @endora-commerce/mod-crm@0.114.0
  - @endora-commerce/mod-tasks@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/mod-custom-fields@0.114.0
  - @endora-commerce/mod-projects@0.114.0
  - @endora-commerce/mod-admin-roles@0.114.0
  - @endora-commerce/mod-inventory@0.114.0
  - @endora-commerce/mod-megamenu@0.114.0
  - @endora-commerce/mod-admin-users@0.114.0
  - @endora-commerce/mod-credit-limits@0.114.0
  - @endora-commerce/mod-price-lists@0.114.0

## 0.113.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [d6ef074]
- Updated dependencies [4f23016]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [2661054]
- Updated dependencies [e8cfcf6]
- Updated dependencies [7db432c]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [223205d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [2bb1397]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [f1d2026]
- Updated dependencies [664454a]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [dd7395d]
- Updated dependencies [dd7395d]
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
- Updated dependencies [7c3bcf5]
- Updated dependencies [a3e5547]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [6cc31b6]
- Updated dependencies [533f9f8]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [24d63e2]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [533f9f8]
- Updated dependencies [6cc31b6]
- Updated dependencies [3086641]
- Updated dependencies [9c4ffea]
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [24d63e2]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [b6bb058]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [7150080]
- Updated dependencies [a610930]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [f182877]
- Updated dependencies [8b80bd6]
- Updated dependencies [f182877]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [051e2e0]
- Updated dependencies [c18ca59]
- Updated dependencies [c18ca59]
- Updated dependencies [dca8dc0]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [b5da776]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [c197958]
- Updated dependencies [af719ba]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/mod-organizations@0.113.0
  - @endora-commerce/platform@0.113.0
  - @endora-commerce/mod-customer-accounts@0.113.0
  - @endora-commerce/mod-crm@0.113.0
  - @endora-commerce/mod-catalog@0.113.0
  - @endora-commerce/mod-inventory@0.113.0
  - @endora-commerce/mod-projects@0.113.0
  - @endora-commerce/mod-tasks@0.113.0
  - @endora-commerce/mod-admin-users@0.113.0
  - @endora-commerce/mod-admin-roles@0.113.0
  - @endora-commerce/mod-credit-limits@0.113.0
  - @endora-commerce/mod-custom-fields@0.113.0
  - @endora-commerce/mod-megamenu@0.113.0
  - @endora-commerce/mod-price-lists@0.113.0

## 0.112.0

### Patch Changes

- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [2c67b8b]
- Updated dependencies [9eaa409]
- Updated dependencies [4b483d8]
- Updated dependencies [1042e2a]
- Updated dependencies [19885e5]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [d7d1f10]
- Updated dependencies [b2ae377]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [e78d27d]
- Updated dependencies [fd27113]
- Updated dependencies [b2b41eb]
- Updated dependencies [988436f]
- Updated dependencies [932821f]
- Updated dependencies [4fdc335]
- Updated dependencies [ced3b46]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [1306e55]
- Updated dependencies [8e7684c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [957112c]
- Updated dependencies [7be07f6]
- Updated dependencies [c2bd458]
- Updated dependencies [cec9beb]
- Updated dependencies [b27a76c]
- Updated dependencies [2614e4f]
- Updated dependencies [36344ed]
- Updated dependencies [1d039e0]
- Updated dependencies [90320fd]
- Updated dependencies [e9af4f0]
- Updated dependencies [89dc3b1]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [56eebb9]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [602e92e]
- Updated dependencies [31b5403]
- Updated dependencies [44c09b1]
- Updated dependencies [48169e4]
- Updated dependencies [bdd9e47]
- Updated dependencies [e685326]
- Updated dependencies [cb75825]
- Updated dependencies [f3b2ec8]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [7329865]
- Updated dependencies [b276d8c]
- Updated dependencies [2040ae9]
- Updated dependencies [45fd8dc]
- Updated dependencies [25f30c4]
- Updated dependencies [9f37a4c]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [79e4b6a]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [d160516]
- Updated dependencies [50d451b]
- Updated dependencies [edbe4ef]
- Updated dependencies [204b98c]
- Updated dependencies [a02b5e6]
- Updated dependencies [df16345]
- Updated dependencies [98c0411]
- Updated dependencies [983e270]
- Updated dependencies [a8261aa]
- Updated dependencies [011a04b]
- Updated dependencies [f64646d]
- Updated dependencies [b2c1723]
- Updated dependencies [ab0ad24]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [1fa98ed]
- Updated dependencies [bfbcac2]
- Updated dependencies [82c5d94]
- Updated dependencies [ee6062c]
- Updated dependencies [e6a14bf]
- Updated dependencies [9868c7c]
- Updated dependencies [6735d52]
- Updated dependencies [820f089]
- Updated dependencies [bfc21d3]
- Updated dependencies [3f34877]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [b98739c]
- Updated dependencies [94e68f9]
- Updated dependencies [4e7afbf]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [5850aac]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [c56895b]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [3821b39]
- Updated dependencies [2d0537e]
- Updated dependencies [2d0537e]
- Updated dependencies [2d0537e]
- Updated dependencies [2d0537e]
- Updated dependencies [0686447]
- Updated dependencies [8a06dc5]
- Updated dependencies [fa6959b]
- Updated dependencies [5fb3cd3]
- Updated dependencies [9eee781]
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
- Updated dependencies [cd9a755]
- Updated dependencies [2e287a5]
- Updated dependencies [9d6f006]
- Updated dependencies [5e76569]
- Updated dependencies [5e76569]
- Updated dependencies [d243d1a]
- Updated dependencies [49328cf]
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
- Updated dependencies [81fcc3f]
- Updated dependencies [318af94]
- Updated dependencies [83589de]
- Updated dependencies [4425200]
- Updated dependencies [14ea619]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/mod-catalog@0.112.0
  - @endora-commerce/mod-organizations@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/mod-inventory@0.112.0
  - @endora-commerce/mod-customer-accounts@0.112.0
  - @endora-commerce/mod-admin-users@0.112.0
  - @endora-commerce/mod-megamenu@0.112.0
  - @endora-commerce/mod-price-lists@0.112.0
  - @endora-commerce/mod-custom-fields@0.112.0
  - @endora-commerce/mod-credit-limits@0.112.0
  - @endora-commerce/mod-crm@0.112.0
  - @endora-commerce/mod-projects@0.112.0
  - @endora-commerce/mod-tasks@0.112.0
  - @endora-commerce/mod-admin-roles@0.112.0

## 0.111.0

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- b918cf6: Readers of an organization's tax ID handle a personal organization, which has no tax ID since this release (`taxId: null`). An order placed by a personal organization carries no `billingAddress.taxId`, a quote document prints no tax ID for its buyer, and the push-audience organization picker shows no hint for it — each as before, now by data rather than by recognising the old placeholder. The demo composition finds the demo organisation by its tax ID with the tree's root first, as `organizationDetailsPort.findByTaxId` does, so a branch sharing that tax ID is never taken for it.
- Updated dependencies [baa0dae]
- Updated dependencies [e72d21d]
- Updated dependencies [ee0698d]
- Updated dependencies [7e98b2c]
- Updated dependencies [0e16877]
- Updated dependencies [0e14e9b]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [f8382b4]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [8abfd03]
- Updated dependencies [7616ef1]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [134ec2f]
- Updated dependencies [644739b]
- Updated dependencies [acf188b]
- Updated dependencies [f14855e]
- Updated dependencies [fdc3064]
- Updated dependencies [fc16db9]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [67f1463]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [761d9c4]
- Updated dependencies [8a4aae1]
- Updated dependencies [8e7f794]
- Updated dependencies [ecbf12a]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [695636f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [990e457]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [52831b7]
- Updated dependencies [a2d306f]
- Updated dependencies [52831b7]
- Updated dependencies [38f8f5b]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [bf257b8]
- Updated dependencies [98cbe0f]
- Updated dependencies [e435bad]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [5c148de]
- Updated dependencies [577e94c]
- Updated dependencies [4d0a26d]
- Updated dependencies [036865c]
- Updated dependencies [036865c]
- Updated dependencies [75027ef]
- Updated dependencies [020c3aa]
- Updated dependencies [e30c1cb]
- Updated dependencies [37532da]
- Updated dependencies [2d95d4a]
- Updated dependencies [bfdbeaf]
- Updated dependencies [cbfe104]
- Updated dependencies [4b12959]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [021a254]
- Updated dependencies [20cda0c]
- Updated dependencies [fbb3ec7]
- Updated dependencies [96ea07d]
- Updated dependencies [96ac13d]
- Updated dependencies [1978586]
- Updated dependencies [32384c9]
- Updated dependencies [d1cbf57]
- Updated dependencies [1774bf5]
- Updated dependencies [44ad9cd]
- Updated dependencies [48cefef]
- Updated dependencies [c0a6d85]
- Updated dependencies [48b2505]
- Updated dependencies [48b2505]
- Updated dependencies [48b2505]
- Updated dependencies [6bfd758]
- Updated dependencies [c24bd3c]
- Updated dependencies [86a6a0c]
- Updated dependencies [23e8b43]
- Updated dependencies [6b664cd]
- Updated dependencies [939c455]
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
- Updated dependencies [d0c5dc8]
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [848847d]
- Updated dependencies [3ba42a1]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [5f8eede]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [93146d1]
- Updated dependencies [44529a4]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [a3c088f]
- Updated dependencies [4933779]
- Updated dependencies [b064fec]
- Updated dependencies [b064fec]
- Updated dependencies [b064fec]
- Updated dependencies [b064fec]
- Updated dependencies [b064fec]
- Updated dependencies [51b4e5c]
- Updated dependencies [51b4e5c]
- Updated dependencies [51b4e5c]
- Updated dependencies [51b4e5c]
- Updated dependencies [4933779]
- Updated dependencies [4933779]
- Updated dependencies [c41cd09]
- Updated dependencies [42a9a4b]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
- Updated dependencies [04bdf9c]
  - @endora-commerce/mod-crm@0.111.0
  - @endora-commerce/mod-projects@0.111.0
  - @endora-commerce/mod-tasks@0.111.0
  - @endora-commerce/mod-inventory@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/mod-megamenu@0.111.0
  - @endora-commerce/mod-organizations@0.111.0
  - @endora-commerce/mod-price-lists@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/mod-admin-roles@0.111.0
  - @endora-commerce/mod-admin-users@0.111.0
  - @endora-commerce/mod-catalog@0.111.0
  - @endora-commerce/mod-credit-limits@0.111.0
  - @endora-commerce/mod-customer-accounts@0.111.0
  - @endora-commerce/mod-custom-fields@0.111.0

## 0.110.0

### Minor Changes

- 9bfb0b8: The legacy two-value organization role is removed (`specs/170-organization-roles/`, WP-12). Breaking for every consumer that still names it. A member holds a role **id**, and what they may do follows from that role's permissions. Old → new:

  - `organizationRoleSchema` and `OrganizationRole` (`'organization_admin' | 'regular_user'`, from `common.ts`) are removed. Use `OrganizationRoleRef` (`{ id, name, kind }`) and `OrganizationRoleKind` (`administrator`, `member`, `custom`) instead.
  - `CustomerAccountRole` is removed, and so are `CustomerAccountRecord.role` and `CustomerAccountCreateInput.role`. Read and write `organizationRoleId` instead; it is required on create.
  - `CustomerAccountReadPort.countByOrganizationRole(organizationId, role, options)` is removed. Use `countAdministrators(organizationId, options)`, which takes the same options. `listByOrganization` still answers the Organization's _Administrator_ holders first, then by creation date.
  - `CustomerRolePort.changeRole(organizationId, customerAccountId, newRole)` is removed. Use `customerAccountRoleCommandPort.changeRole({ organizationId, customerAccountId, roleId })`, the `customer_account.change_role` Command. `customerRolePort` keeps `listMembers` and `removeMember`.
  - `RfqCustomerContext.isOrgAdmin` is removed. Ask `OrganizationPermissionPort.isAdministrator(subject)` instead (research R-30). `carts`, `orders`, `quick_order` and `shopping_lists` no longer pass it.
  - `OrganizationRecord.requiresCartApproval`, `OrganizationCartApprovalWritePort` (the container name `organizationCartApprovalWritePort` is no longer registered), `CartApprovalPolicyWriteResult`, `setCartApprovalPolicySchema` / `SetCartApprovalPolicy` and `cartApprovalPolicyResponseSchema` / `CartApprovalPolicyResponse` are removed, together with the `organization.set_cart_approval_policy` Command. Approval now follows the member's `carts.order_without_approval` permission (OR-3), and the policy endpoints were already removed.
  - On responses, `role` is no longer described on `customerAccountSchema`, `customerLoginResponseSchema`'s `customerAccount` or `impersonationStartResponseSchema`'s `impersonatedCustomerAccount`. `organizationRole` is now **required** on all three, and `permissions` is required on the first two: every producer sends them. `POST /api/v1/admin/organizations/:id/impersonate` (`admin_users`) no longer sends `role` and now sends `organizationRole`, read through `organizationRoleReadPort` (an acknowledged dependency on `organizations`); `POST /api/v1/admin/customers/:id/impersonate` (`customers`) always sends it.
  - The request schemas `inviteMemberRequestSchema` (`{ email, role? }`), `changeMemberRoleRequestSchema` (`{ role }`), `adminDirectMemberRequestSchema` (`role?`) and `adminPatchMemberRoleRequestSchema` (`{ role, expectedUpdatedAt? }`) are removed. Use `inviteMemberToRoleRequestSchema`, `assignMemberRoleRequestSchema`, `adminDirectMemberToRoleRequestSchema` and `adminAssignMemberRoleRequestSchema`, which take `roleId`. They stay strict, so a body that still sends `role` is refused with `400`.
  - The customers CSV export (`import_export`) carries `organization_role_name` (a predefined role's English label, or a custom role's name) and `organization_role_kind` (`administrator`, `member`, `custom`) in place of its `role` column. It reads them through `organizationRoleReadPort`, a new non-binding `degrades-without` edge on `organizations`. The export is export-only, so no import is affected.
  - `carts`' published bundles (`i18n/en.json`, `i18n/pl.json`) drop five unread keys that described the removed policy and the administrator-only approval: `approval.banner.pending`, `approval.banner.rejected`, `approval.banner.policy_on`, `approval.banner.policy_off` and `reject.email.body`.
  - The `CustomerAccount` entity loses `role`. `Organization` loses `requiresCartApproval`, and `OrganizationInvitation` loses `role`, so its `organizationRoleId` is now required. Nothing writes the legacy value any more.
  - New migrations `Migration20261104T094535OrganizationsDropLegacyRoleColumns` (M4) and `Migration20261104T094540CustomerAccountsDropLegacyRoleColumn` (M5):
    - M4 drops `organizations.requires_cart_approval`, `organization_invitations.role` and the invitation default trigger that read it.
    - M5 drops `customer_accounts.role` with its index.
    - M5 also redefines the account default: an account inserted without a role holds _Administrator_ in a personal Organization, else _Member_.
    - Each `down()` re-derives the dropped values from the role reference.

### Patch Changes

- a206da9: The demo buyer is created holding the demo organization's _Administrator_ role (`specs/170-organization-roles/`, WP-02b).
- 3f020ba: Product names, descriptions, alt texts, attachment and packaging-unit names are read at the document's sales channel and language — Channel × language → Channel → Global — through `catalogProductAvailabilityPort.effectiveTexts`, or as the Global string where there is no channel (feature 174). Basket, quote and order snapshots take the effective name when the line is created; a deliberately empty packaging-unit name at the scope keeps the Global name. The back-in-stock e-mail shows the Global name.
- 0b64c13: English page titles, dialog titles, command-palette action labels, settings group names and
  documentation page titles now use sentence case, like the module names and sidebar labels
  before them. For example, "Quote Requests" becomes "Quote requests", "CMS Pages" becomes
  "CMS pages" and the "Quick Order" settings group becomes "Quick order". Polish strings are
  unchanged. Product names keep their capitals: Page Builder, Google Analytics, LinkedIn and
  Meta among them.

  The admin search group labels change the same way: "Quote Requests" becomes "Quote requests"
  and "Sales Opportunities" becomes "Sales opportunities". The demo megamenu's English button
  label becomes "Quick order". The demo seed does not rewrite a menu it has already created, so an
  existing demo database keeps "Quick Order" until it is seeded afresh or the label is edited on
  the megamenu screen.

  The settings group names are updated in the database the next time the settings manifest
  reconciler runs at boot. Nothing has to be migrated.

- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [a206da9]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [4b7543c]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [5303aab]
- Updated dependencies [5303aab]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [ca52dff]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [c06e6d2]
- Updated dependencies [e80113d]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [0dc1e3f]
- Updated dependencies [f37b9e4]
- Updated dependencies [59cb01c]
- Updated dependencies [1c0068f]
- Updated dependencies [bf1cc2d]
- Updated dependencies [34eedab]
- Updated dependencies [ff60e93]
- Updated dependencies [ff60e93]
- Updated dependencies [ff60e93]
- Updated dependencies [a0bba32]
- Updated dependencies [6f19230]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [613a563]
- Updated dependencies [f9eba37]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [3890037]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [2056a2e]
- Updated dependencies [5bbb389]
- Updated dependencies [d591bbe]
- Updated dependencies [5bbb389]
- Updated dependencies [54ad556]
- Updated dependencies [0b64c13]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [8ad737c]
- Updated dependencies [d24be0e]
- Updated dependencies [a9398c8]
- Updated dependencies [90a4a76]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [2d0bc18]
- Updated dependencies [d46d414]
- Updated dependencies [73e2eec]
- Updated dependencies [f00a20d]
- Updated dependencies [29d7e90]
- Updated dependencies [987a7e9]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [e46d233]
- Updated dependencies [58a1632]
- Updated dependencies [14fe4fb]
- Updated dependencies [289fc12]
- Updated dependencies [76d89ab]
- Updated dependencies [bb77ac3]
- Updated dependencies [6bd2ab7]
- Updated dependencies [ca120cc]
- Updated dependencies [a3502c0]
- Updated dependencies [fd70455]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [2c6fba0]
- Updated dependencies [b3ec2a8]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [6d1d284]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/mod-organizations@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/mod-customer-accounts@0.110.0
  - @endora-commerce/mod-admin-users@0.110.0
  - @endora-commerce/mod-catalog@0.110.0
  - @endora-commerce/mod-crm@0.110.0
  - @endora-commerce/mod-custom-fields@0.110.0
  - @endora-commerce/mod-inventory@0.110.0
  - @endora-commerce/mod-price-lists@0.110.0
  - @endora-commerce/mod-projects@0.110.0
  - @endora-commerce/mod-tasks@0.110.0
  - @endora-commerce/mod-admin-roles@0.110.0
  - @endora-commerce/mod-megamenu@0.110.0
  - @endora-commerce/mod-credit-limits@0.110.0

## 0.109.0

### Minor Changes

- 9b3e7f0: The megamenu becomes the storefront's navigation bar (`specs/168-megamenu-navigation-bar/`, issue #522).

  **Breaking** (owner ruling: no backward compatibility for stored menus or the megamenu wire contract):

  - A top-level item is a **tab** and must carry a `presentation` — `link`, `dropdown`, `mega` or `catalog` — and may carry an `alignment` (`start`, `end`); no other item may carry either. `PUT /api/v1/admin/megamenu/menus/:id/items` refuses a tab without one, a tab of kind `asset`, `cms-block-embed` or `category-tree` (`400 MEGAMENU_KIND_NOT_ALLOWED_AS_TAB`), a `link` tab with children or of kind `group` (`400 MEGAMENU_LINK_TAB_INVALID`), and an `external-link`, `button` or `group` with no label (`400 MEGAMENU_LABEL_REQUIRED`).
  - `ResolvedMenuItem.id` and `parentId` are strings, not uuids: a category a `category-tree` expands to has the id `<tree item id>:<category id>`. Tabs carry `presentation` and `alignment`. A `category-tree` never appears in a resolved tree.
  - The migration `20261029T162855_megamenu_navigation_bar` adds `presentation`, `alignment` and `audience` to `megamenu_items` and makes every stored top-level item a start-aligned `mega` tab; nothing else is converted. The Redis prefix moves to `megamenu:v2:`.
  - The storefront header renders the menu's tabs and nothing else: the hard-coded _Wszystkie kategorie_ trigger and Quick Order button are gone, and so is the mobile drawer's Quick Order promo. A deployment that wants them configures them as tabs; the demo menu does.

  Added:

  - `@endora-commerce/contracts`: item kinds `group` (a heading; a column of a `mega` panel) and `category-tree` (`{ rootCategoryId, depth: 1–3 }`); `megamenuPresentationSchema`, `megamenuAlignmentSchema`, `megamenuAudienceSchema`, `MEGAMENU_TAB_KINDS`, `MEGAMENU_LABEL_INHERITING_KINDS`; `CmsPageReadPort.findStorefrontLinks`; `effectiveCustomerGroupId`, moved from `@endora-commerce/mod-price-lists`, which re-exports it.
  - `@endora-commerce/mod-megamenu`: a `category-tree` expands to the catalogue's live categories on every resolution, from one catalogue read; an empty label on a category link, page link or tree inherits the target's name; a page link follows the page's name, slug and parent path per language. Every item has an audience — everyone, guests, signed-in customers, or customers whose effective customer group is one of the chosen ones — and the storefront API answers each visitor only their items, with `Cache-Control: private, no-store` for an identified caller. Every write runs as a Command with one audit entry (`megamenu.*`), and the module joins the Command Bus coverage check. New dependencies on `customer_accounts` and `organizations`, both non-deactivatable. The editor shows a tab's presentation and alignment, offers the kinds a level allows, sets audiences with customer groups, configures category trees, and marks hidden items in the tree.
  - `@endora-commerce/mod-megamenu`: a tab with a link of its own and a panel can follow its link on click (`clickNavigates`, migration `20261029T190956_megamenu_tab_click_navigates`); the storefront renders it as its link plus a separate toggle for the panel. The `catalog` presentation is named _Panel with side list_ in the editor, and its _All in …_ link appears only for a category.
  - `@endora-commerce/mod-cms`: `findStorefrontLinks(ids, { salesChannelId, language, channelDefaultLanguage })` on the page read port — a page's localised name and its URL in the channel's tree for that language.
  - `@endora-commerce/mod-settings`: the cache flush names `megamenu:v2:*`.
  - `@endora-commerce/mod-catalog`: the demo categories carry Polish names.
  - `@endora-commerce/demo-composition`: the demo menu is a _Wszystkie kategorie_ catalogue tab over the demo category tree, and a Quick Order button at the end of the bar.

- 5aa5bc2: The demo shop has Projects and Tasks to show.

  Two new composition steps, each guarded by the presence of every module it touches:

  - **projects for the demo organisation, and a Template** (`projects`, `organizations`,
    `admin_users`, `orders`) — the Template _Showroom fit-out_ (four Stages, the first gated by two
    Stage Tasks) and four Projects made from it: one open in that first Stage, one completed, one
    lost and one internal, with the demo administrator as Project Manager and the demo Sales Reps
    as Members. The open and the completed Project each hold one of the demo organisation's Orders
    where one exists.
  - **stage tasks of the demo projects** (`tasks`, `projects`, `admin_users`) — the Tasks those
    Projects' Stages made, created by the demo administrator. Where `tasks` is absent the step is
    a reported skip and the Projects are seeded all the same.

  Both are withdrawn by id on `demo reset`. **`demo reset` also withdraws the Projects an
  administrator opened for the demo organisation since**, which used to refuse the reset (the
  organisation's foreign key from `project_organizations` is `on delete restrict`): two new
  sections of the used-demo withdrawal delete the Tasks of those Projects, then the Projects that
  are the demo organisation's alone, whole. A Project it shares with another organisation stays;
  only the demo organisation's place on it and its links to the demo organisation's records go. An
  internal Project is never matched. The package gains `@endora-commerce/mod-projects` and
  `@endora-commerce/mod-tasks` as optional peer dependencies.

- fa73678: The demo shop has Tasks of its own to show (`specs/165-task-management/` R-23).

  - A new composition step, **standalone tasks of the demo administrators** (`tasks`,
    `admin_users`, `orders`), seeds ten Tasks of no Project: a parent with three sub-tasks, two
    tags and the seeded priorities, start and due dates, assignees across the demo administrator
    and Sales Reps, two comments that refer to a person and to other Tasks, one private Task and
    one draft of the demo administrator's. The call-back Task links the demo organisation's newest
    Order where one exists. Where `tasks` is absent the step is a reported skip. It is withdrawn by
    id on `demo reset`, its two tags with it.
  - The demo Projects' Stage Tasks now carry their Stage Task definition's id as their source key,
    as a materialisation writes it, so retrying a demo Stage's Task creation adds none.

### Patch Changes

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

- Updated dependencies [5d192d3]
- Updated dependencies [9b45768]
- Updated dependencies [f91e55f]
- Updated dependencies [e4d86da]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [cdf36fd]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
- Updated dependencies [9d71126]
- Updated dependencies [1a6c47e]
- Updated dependencies [50338a6]
- Updated dependencies [0e33ca9]
- Updated dependencies [ff1c5da]
- Updated dependencies [bf60414]
- Updated dependencies [36cdf11]
- Updated dependencies [b12a2a1]
- Updated dependencies [22604fa]
- Updated dependencies [514cbf7]
- Updated dependencies [0e33ca9]
- Updated dependencies [9ff8307]
- Updated dependencies [a76d6ee]
- Updated dependencies [d560d58]
- Updated dependencies [0e33ca9]
- Updated dependencies [634edd0]
- Updated dependencies [dcbd154]
- Updated dependencies [678fed1]
- Updated dependencies [ed54c82]
- Updated dependencies [fd2ac2d]
- Updated dependencies [07f3764]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [ea892d5]
- Updated dependencies [678fed1]
- Updated dependencies [dcbd154]
- Updated dependencies [a76d6ee]
- Updated dependencies [473ef09]
- Updated dependencies [22604fa]
- Updated dependencies [6789af2]
- Updated dependencies [9a38360]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [3aba2e1]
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
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [4bc5c7f]
- Updated dependencies [4bc5c7f]
- Updated dependencies [91dfab5]
- Updated dependencies [4bc5c7f]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [77c01b1]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [bec2e83]
- Updated dependencies [a166cfd]
- Updated dependencies [24ef6aa]
- Updated dependencies [1a88646]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [bd7968e]
- Updated dependencies [ffb2aec]
- Updated dependencies [c73366c]
- Updated dependencies [c73366c]
- Updated dependencies [87af080]
- Updated dependencies [b0a1e48]
- Updated dependencies [c99b4cd]
- Updated dependencies [d86466f]
- Updated dependencies [8eb0fcb]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
- Updated dependencies [df95f59]
- Updated dependencies [70092cf]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [04fa275]
- Updated dependencies [ed85493]
- Updated dependencies [8f61649]
- Updated dependencies [32ff3c1]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [55864a1]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [55864a1]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [11b0eb8]
- Updated dependencies [55864a1]
- Updated dependencies [8f7c38e]
- Updated dependencies [11b0eb8]
- Updated dependencies [55864a1]
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/mod-catalog@0.109.0
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/mod-price-lists@0.109.0
  - @endora-commerce/mod-inventory@0.109.0
  - @endora-commerce/mod-admin-users@0.109.0
  - @endora-commerce/mod-megamenu@0.109.0
  - @endora-commerce/mod-crm@0.109.0
  - @endora-commerce/mod-projects@0.109.0
  - @endora-commerce/mod-tasks@0.109.0
  - @endora-commerce/mod-organizations@0.109.0
  - @endora-commerce/mod-custom-fields@0.109.0
  - @endora-commerce/mod-admin-roles@0.109.0
  - @endora-commerce/mod-credit-limits@0.109.0
  - @endora-commerce/mod-customer-accounts@0.109.0

## 0.108.0

### Minor Changes

- 14bcf1d: Feature 160 (D-287 P1) on the edges of pricing.

  - **customer_accounts** — demo data of its own: the _VIP_ customer group (code `demo-vip`) of the owner's E3 pricing scenario; `demo reset` withdraws it by its code.
  - **import_export** — the products import refuses a file carrying a `default_price`, `defaultPrice`, `price`, `price_override` or `priceOverride` column with `400 PRICE_SET_IN_PRICE_BOOKS` and imports nothing: a product has no price of its own, so the column would otherwise be dropped without a word. Adapters may declare such columns with the new `refusedHeader`.
  - **demo-composition** — the price-list backfill step (`DefaultPriceListMigrator` over each product's `defaultPrice`) is replaced by _base prices and price books over the demo catalogue_, which calls `price_lists`' `seedDemoPriceBooks` with the demo's ids, and _demo organisation joins the VIP customer group_; the `color` attribute is flagged as a price-rule attribute.

### Patch Changes

- Updated dependencies [0bd5a2b]
- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [20af5d5]
- Updated dependencies [bc1b52c]
- Updated dependencies [7995063]
- Updated dependencies [1846a38]
- Updated dependencies [b124db8]
- Updated dependencies [ee26beb]
- Updated dependencies [44c1615]
- Updated dependencies [3d1e47c]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [14bcf1d]
- Updated dependencies [14bcf1d]
- Updated dependencies [337fb65]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [256e488]
- Updated dependencies [14bcf1d]
- Updated dependencies [e47b84b]
- Updated dependencies [b583f89]
- Updated dependencies [715ddcf]
- Updated dependencies [8d62ff8]
- Updated dependencies [e358ccb]
- Updated dependencies [6865b14]
- Updated dependencies [9434cbc]
- Updated dependencies [df3b5c2]
- Updated dependencies [f3bab60]
- Updated dependencies [badca15]
- Updated dependencies [7f33967]
- Updated dependencies [2974ffa]
- Updated dependencies [e3aef9b]
- Updated dependencies [a71bc5a]
- Updated dependencies [a2cfed7]
- Updated dependencies [86050a0]
- Updated dependencies [87ac085]
- Updated dependencies [c092719]
- Updated dependencies [20d563e]
- Updated dependencies [26ad8db]
- Updated dependencies [87f673d]
- Updated dependencies [0194c0c]
- Updated dependencies [528aec6]
- Updated dependencies [bf6e980]
- Updated dependencies [ad341ed]
- Updated dependencies [d99d6c1]
- Updated dependencies [5001ba1]
- Updated dependencies [84f4165]
- Updated dependencies [2b9689b]
- Updated dependencies [0ef7316]
- Updated dependencies [ceeab70]
- Updated dependencies [456b948]
- Updated dependencies [5f7cbdf]
- Updated dependencies [8026d81]
- Updated dependencies [301a69f]
- Updated dependencies [af57b55]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [ae25fed]
- Updated dependencies [c781cd6]
- Updated dependencies [a9c72e8]
- Updated dependencies [fdd86e3]
- Updated dependencies [af57b55]
- Updated dependencies [615a5c9]
- Updated dependencies [ef1318e]
- Updated dependencies [29626f4]
- Updated dependencies [004c513]
- Updated dependencies [c9b9d27]
- Updated dependencies [4d07648]
- Updated dependencies [74faecb]
- Updated dependencies [ce572ca]
- Updated dependencies [4d919e6]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [6f1e0ec]
- Updated dependencies [b0e1abd]
- Updated dependencies [0d0a1c6]
- Updated dependencies [cec838d]
- Updated dependencies [96c07f5]
- Updated dependencies [6f1e0ec]
- Updated dependencies [8f08235]
- Updated dependencies [55d957b]
- Updated dependencies [9a2d1f8]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [108955f]
- Updated dependencies [53e88c7]
- Updated dependencies [eda7da8]
- Updated dependencies [359ee2b]
- Updated dependencies [8e4f87a]
- Updated dependencies [8f0fd0e]
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [efaf8a3]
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
- Updated dependencies [4d49029]
- Updated dependencies [d2d3d9a]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [a8919dc]
- Updated dependencies [e6f3a78]
  - @endora-commerce/mod-catalog@0.108.0
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0
  - @endora-commerce/mod-crm@0.108.0
  - @endora-commerce/mod-custom-fields@0.108.0
  - @endora-commerce/mod-organizations@0.108.0
  - @endora-commerce/mod-price-lists@0.108.0
  - @endora-commerce/mod-customer-accounts@0.108.0
  - @endora-commerce/mod-credit-limits@0.108.0
  - @endora-commerce/mod-admin-roles@0.108.0
  - @endora-commerce/mod-admin-users@0.108.0
  - @endora-commerce/mod-inventory@0.108.0
  - @endora-commerce/mod-megamenu@0.108.0

## 0.107.0

### Minor Changes

- cc623f7: `demo reset` withdraws the demo organisation's rows in `pwa`'s new
  `push_notification_preferences` table (a customer's account-wide push choices), as it already did
  for `push_subscriptions`. The section is skipped, and reported as such, on an instance where `pwa`
  was never installed.

### Patch Changes

- 5d52b9f: The demo organisation is assigned the system-default sales channel the retail store adopts, so
  the demo buyer may shop there once sales-channel access is enforced; the reset withdraws the
  assignment with the buyer.
- Updated dependencies [fcf4d09]
- Updated dependencies [cad6a6e]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [70bb5e5]
- Updated dependencies [70bb5e5]
- Updated dependencies [76f9757]
- Updated dependencies [76f9757]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [bf9881f]
- Updated dependencies [bf9881f]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [ac24f80]
- Updated dependencies [ac24f80]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [649fe8d]
- Updated dependencies [248a9df]
- Updated dependencies [248a9df]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [2933bf0]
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
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/contracts@0.107.0
  - @endora-commerce/mod-price-lists@0.107.0
  - @endora-commerce/platform@0.107.0
  - @endora-commerce/mod-catalog@0.107.0
  - @endora-commerce/mod-customer-accounts@0.107.0
  - @endora-commerce/mod-crm@0.107.0
  - @endora-commerce/mod-organizations@0.107.0
  - @endora-commerce/mod-admin-users@0.107.0
  - @endora-commerce/mod-admin-roles@0.107.0
  - @endora-commerce/mod-credit-limits@0.107.0
  - @endora-commerce/mod-custom-fields@0.107.0
  - @endora-commerce/mod-inventory@0.107.0
  - @endora-commerce/mod-megamenu@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/mod-admin-roles@0.106.0
  - @endora-commerce/mod-admin-users@0.106.0
  - @endora-commerce/mod-catalog@0.106.0
  - @endora-commerce/mod-credit-limits@0.106.0
  - @endora-commerce/mod-crm@0.106.0
  - @endora-commerce/mod-custom-fields@0.106.0
  - @endora-commerce/mod-customer-accounts@0.106.0
  - @endora-commerce/mod-inventory@0.106.0
  - @endora-commerce/mod-megamenu@0.106.0
  - @endora-commerce/mod-organizations@0.106.0
  - @endora-commerce/mod-price-lists@0.106.0

## 0.105.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [1ba6b26]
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
- Updated dependencies [fcab32c]
- Updated dependencies [8ee69de]
- Updated dependencies [8d4440f]
- Updated dependencies [34fe84f]
- Updated dependencies [e308af9]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [fd3f055]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/mod-admin-users@0.105.0
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0
  - @endora-commerce/mod-admin-roles@0.105.0
  - @endora-commerce/mod-price-lists@0.105.0
  - @endora-commerce/mod-catalog@0.105.0
  - @endora-commerce/mod-crm@0.105.0
  - @endora-commerce/mod-inventory@0.105.0
  - @endora-commerce/mod-organizations@0.105.0
  - @endora-commerce/mod-customer-accounts@0.105.0
  - @endora-commerce/mod-custom-fields@0.105.0
  - @endora-commerce/mod-credit-limits@0.105.0
  - @endora-commerce/mod-megamenu@0.105.0

## 0.104.0

### Minor Changes

- 22e2cea: The demo sales pipeline plans Events. The step `sales opportunities for the demo organisation`
  now writes eight Events on six of the eight open demo opportunities — site visits, calls and two
  all-day deadlines — so the CRM Calendar and an opportunity's Events tab have something to show
  on a freshly seeded shop.

  - They are dated from the day of the seed: seven in the coming two weeks and one five days back.
  - **None has a reminder.** A seeded demo writes no notification and sends no e-mail.
  - The closed opportunities have none: the Calendar shows active opportunities only.
  - An all-day demo Event is a whole UTC day (`timeZone: 'UTC'`); a timed one is planned in
    `Europe/Warsaw`, inside the working day.

  Nothing the package exports changes: the pipeline's declarations are not on its barrel.

  `pnpm run cli demo reset` removes the Events with their opportunities. An opportunity that was
  already seeded before this change is left exactly as it is, as every re-seed leaves it — it
  gains no Event; reset and seed again to get them.

- 11ae65b: The demo shop gains a sales pipeline. A new step, `sales opportunities for the demo
organisation`, creates twelve CRM opportunities for the demo organisation — two in each status of
  the default workflow (`new`, `qualified`, `proposal`, `negotiation`, `won`, `lost`) — assigned
  across the two demo sales representatives with one left unassigned, with status history dated
  over the three months before the seed, the `crm` module's demo tags, the demo buyer as contact
  person on four of them, six notes and internal messages, and references to a demo product and to
  a person. Eleven carry a value entered by hand and one is set to be calculated from its linked
  documents. None is linked to an order or a quote request: the demo shop has neither.

  `pnpm run cli demo seed` adds the pipeline to a shop that is already seeded and leaves an
  opportunity that is already there untouched; `pnpm run cli demo reset` removes exactly these
  twelve, by id. The step runs only when `crm`, `organizations`, `admin_users`,
  `customer_accounts` and `catalog` are all installed and switched on, and is reported as skipped
  otherwise. The rows are written directly rather than through CRM's commands, so a seeded
  opportunity's History tab is empty.

  **Run `demo reset` with CRM switched on.** While `crm` is off the step is skipped in both
  directions, the opportunities keep referencing the demo organisation, and the reset stops at
  `organizations` with a foreign-key refusal.

  Two peers are new: `@endora-commerce/mod-crm` (optional, like every module this package wires)
  and `@endora-commerce/contracts`, which an instance already installs for its modules.

### Patch Changes

- 2d39d97: A product attribute carries a new flag, **`isPriceRule`** — whether the attribute may be used as a
  price-building rule in a Price List. It is the pricing sibling of `isPromoRule` and travels the
  same way: `false` by default, set on create, hot-toggled through
  `PATCH /api/v1/admin/catalog/attributes/:key`, and shown as a column and a checkbox on the admin
  Attributes screen.

  - **`@endora-commerce/contracts`** — `createAttributeRequestSchema` and
    `updateAttributeRequestSchema` accept an optional `isPriceRule`;
    `adminAttributeResponseSchema` and `CatalogAttributeView` always carry it; `CatalogAttributeFlag`
    and `CatalogAdminAttributeFlag` gain `'isPriceRule'`, so
    `catalogAttributeReadPort.listByFlag('isPriceRule')` answers the attributes a price rule may name.
    **If you build a `CatalogAttributeView` yourself** — a test double of `CatalogAttributeReadPort`
    is the usual case — add `isPriceRule: false`; the field is required, which is why this is a
    minor in a `0.x` series.
  - **`@endora-commerce/mod-catalog`** — a migration adds `product_attributes.is_price_rule`
    (`boolean not null default false`), and `GET /api/v1/admin/catalog/attributes/by-flag` accepts
    `flag=isPriceRule`.
  - **`@endora-commerce/demo-composition`** — `createAttributeFixture` accepts `isPriceRule`.

  Nothing prices from the flag yet: a Price List's application rule still matches on sales channel,
  customer group, organization, category and currency only. This release records the flag and
  publishes it for the price-rule work to consume.

- Updated dependencies [dbf6778]
- Updated dependencies [44d35a6]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [eb04e42]
- Updated dependencies [ce0471f]
- Updated dependencies [bcd577c]
- Updated dependencies [32775d5]
- Updated dependencies [7af6470]
- Updated dependencies [fd640a0]
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/mod-admin-roles@0.104.0
  - @endora-commerce/mod-catalog@0.104.0
  - @endora-commerce/mod-megamenu@0.104.0
  - @endora-commerce/mod-crm@0.104.0
  - @endora-commerce/mod-custom-fields@0.104.0
  - @endora-commerce/mod-admin-users@0.104.0
  - @endora-commerce/mod-credit-limits@0.104.0
  - @endora-commerce/mod-customer-accounts@0.104.0
  - @endora-commerce/mod-inventory@0.104.0
  - @endora-commerce/mod-organizations@0.104.0
  - @endora-commerce/mod-price-lists@0.104.0
  - @endora-commerce/platform@0.104.0

## 0.103.1

### Patch Changes

- Updated dependencies [7f6a4ba]
  - @endora-commerce/mod-inventory@0.103.1
  - @endora-commerce/mod-admin-roles@0.103.1
  - @endora-commerce/mod-admin-users@0.103.1
  - @endora-commerce/mod-catalog@0.103.1
  - @endora-commerce/mod-credit-limits@0.103.1
  - @endora-commerce/mod-custom-fields@0.103.1
  - @endora-commerce/mod-customer-accounts@0.103.1
  - @endora-commerce/mod-megamenu@0.103.1
  - @endora-commerce/mod-organizations@0.103.1
  - @endora-commerce/mod-price-lists@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- 7f579d2: **A demo seed or reset that stops part-way no longer leaves the demo administrators without a
  role.** An administrator without a role is refused, and a demo run is not one transaction, so the
  pairing of the three demo accounts with their roles can no longer wait for a late step:
  - `demo seed` creates each demo administrator already holding its role. An account that an
    earlier, interrupted run left without a role is given it on the next `demo seed`; a role
    somebody chose for one of these accounts is never replaced.
  - The composition step "demo administrators take their roles" now runs first and only fills in a
    missing role. Its withdrawal no longer unassigns anything.
  - `demo reset` deletes the demo accounts with their role still on them, then the demo's own
    `sales_representative` role. The `platform_admin` role stays.

  `demo seed` now fails, naming the role, if a role a demo administrator needs does not exist,
  rather than creating the account without one.

  **Several processes can start at once on a database that does not hold the
  platform-administrator role yet.** Each process ensures the role at boot; the ones that lose the
  race now find the role the winner created instead of failing to start.

- Updated dependencies [08192f0]
- Updated dependencies [a609ce3]
- Updated dependencies [7f579d2]
- Updated dependencies [f052b7f]
- Updated dependencies [9eb7ed9]
- Updated dependencies [9eb7ed9]
- Updated dependencies [f2a2dca]
- Updated dependencies [11c0962]
  - @endora-commerce/mod-admin-roles@0.103.0
  - @endora-commerce/mod-admin-users@0.103.0
  - @endora-commerce/mod-organizations@0.103.0
  - @endora-commerce/mod-catalog@0.103.0
  - @endora-commerce/platform@0.103.0
  - @endora-commerce/mod-credit-limits@0.103.0
  - @endora-commerce/mod-inventory@0.103.0
  - @endora-commerce/mod-custom-fields@0.103.0
  - @endora-commerce/mod-customer-accounts@0.103.0
  - @endora-commerce/mod-megamenu@0.103.0
  - @endora-commerce/mod-price-lists@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [489a0b6]
- Updated dependencies [489a0b6]
- Updated dependencies [489a0b6]
- Updated dependencies [489a0b6]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/mod-inventory@0.102.0
  - @endora-commerce/mod-catalog@0.102.0
  - @endora-commerce/mod-megamenu@0.102.0
  - @endora-commerce/mod-organizations@0.102.0
  - @endora-commerce/mod-price-lists@0.102.0
  - @endora-commerce/mod-admin-roles@0.102.0
  - @endora-commerce/mod-admin-users@0.102.0
  - @endora-commerce/mod-credit-limits@0.102.0
  - @endora-commerce/mod-custom-fields@0.102.0
  - @endora-commerce/mod-customer-accounts@0.102.0

## 0.101.1

### Patch Changes

- Updated dependencies [69a3717]
  - @endora-commerce/mod-admin-users@0.101.1
  - @endora-commerce/mod-catalog@0.101.1
  - @endora-commerce/mod-credit-limits@0.101.1
  - @endora-commerce/mod-customer-accounts@0.101.1
  - @endora-commerce/mod-custom-fields@0.101.1
  - @endora-commerce/mod-inventory@0.101.1
  - @endora-commerce/mod-megamenu@0.101.1
  - @endora-commerce/mod-organizations@0.101.1
  - @endora-commerce/mod-price-lists@0.101.1
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/mod-admin-roles@0.101.1

## 0.101.0

### Patch Changes

- Updated dependencies [be758bb]
- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [5749604]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/mod-admin-users@0.101.0
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/mod-catalog@0.101.0
  - @endora-commerce/mod-admin-roles@0.101.0
  - @endora-commerce/mod-credit-limits@0.101.0
  - @endora-commerce/mod-custom-fields@0.101.0
  - @endora-commerce/mod-customer-accounts@0.101.0
  - @endora-commerce/mod-inventory@0.101.0
  - @endora-commerce/mod-megamenu@0.101.0
  - @endora-commerce/mod-organizations@0.101.0
  - @endora-commerce/mod-price-lists@0.101.0

## 0.100.2

### Patch Changes

- 54c7417: `demo seed` on an instance scaffolded by the CLI now builds a working demo shop. Before, it created every module's own demo rows and nothing that joins them: `admin@demo.local` and both sales representatives had no admin role (`/admin/me` answered `permissions: []`, so the admin sidebar was empty), and the 203 demo products were sold on no sales channel, so the storefront listed none. The wiring — roles, channel and category bindings, the menu, prices, stock, the demo buyer, attributes, images, attachments and the credit limit — was a file in the platform repository's own host, which no instance had.

  It is now the new package `@endora-commerce/demo-composition`. The platform's operator CLI finds an installed package declaring `"endora": { "type": "demo-composition" }` when the instance's `cli.ts` passes no `demoComposition` loader, and runs it; with none installed, `demo seed` behaves as before and its notice now names the package to add. `endora install --demo` and the new `endora new instance --demo` add the package to the instance's module list and write no file into the tree.

  The demo adopts the instance's system-default sales channel as its retail channel and keeps that channel's code when the operator chose one (`DEFAULT_SALES_CHANNEL_CODE`); only the platform's fallback code, `default`, is renamed `pl_retail`, as before. It used to rename any code, which would have moved the demo off the channel a storefront is built against.

  `@endora-commerce/platform/demo` — the host-internal subpath no module may name — no longer exports `NO_DEMO_COMPOSITION_NOTICE` or the `DemoCompositionLookup` type; their only consumer outside the platform was the loader this change removes. `DemoCompositionInput` stays, as the argument `createDemoComposition` takes.

  To fix an existing instance: `pnpm add -w @endora-commerce/demo-composition` at the instance root (it is a pnpm workspace, so plain `pnpm add` refuses), then `pnpm run cli demo seed` again. The seed is idempotent, so the rows already there are joined rather than duplicated.

- Updated dependencies [54c7417]
- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/mod-admin-roles@0.100.2
  - @endora-commerce/mod-admin-users@0.100.2
  - @endora-commerce/mod-catalog@0.100.2
  - @endora-commerce/mod-credit-limits@0.100.2
  - @endora-commerce/mod-custom-fields@0.100.2
  - @endora-commerce/mod-customer-accounts@0.100.2
  - @endora-commerce/mod-megamenu@0.100.2
  - @endora-commerce/mod-organizations@0.100.2
  - @endora-commerce/mod-price-lists@0.100.2
  - @endora-commerce/mod-inventory@0.100.2
