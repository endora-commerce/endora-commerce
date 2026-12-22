---
'@endora-commerce/contracts': minor
---

`storefrontOriginOf(address)` and `pickStorefrontAddress({ setting, env, fallback? })`, with the types `StorefrontAddress` and `StorefrontAddressSource` and the constant `LOCAL_DEVELOPMENT_STOREFRONT`, in the new `storefront-address` subpath and the package root.

- `storefrontOriginOf` answers the scheme, host and port of an `http(s)` address, or `null` for an address with a user name or a password, another scheme or no host.
- `pickStorefrontAddress` answers the first configured value of the channel's `sales_channels.storefront_url` and `STOREFRONT_BASE_URL`, trimmed, with the rung it came from (`setting`, `env`), else the fallback (`fallback`). The caller passes both values in; the file reads no setting, no environment variable and no network.
