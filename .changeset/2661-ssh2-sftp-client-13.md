---
'@endora-commerce/mod-product-feeds': minor
---

**Breaking.** `@endora-commerce/mod-product-feeds` runs on `ssh2-sftp-client` 13 (13.0.1). Its `ssh2-sftp-client` peer range moves from `^12` to `^13`, so an application that installs it must resolve `ssh2-sftp-client` 13, as the reference backend now does (`^13.0.1`). The `@types/ssh2-sftp-client` peer dependency is gone: `ssh2-sftp-client` 13 ships its own type declarations, so an application removes `@types/ssh2-sftp-client` rather than installing it.

`ssh2-sftp-client` 13 is an ES module only, needs Node 22.12 or later (the platform already requires 22.22.2), and has an `exports` map, so only the bare `ssh2-sftp-client` specifier resolves. An overlay that uses it itself keeps `import SftpClient from 'ssh2-sftp-client'`, drops any deep import such as `ssh2-sftp-client/src/...`, and stops passing `retries` to `connect()`: the option has done nothing since 12.0, and the bundled declarations type `connect()` as `ssh2`'s own options, so the compiler now rejects it. `downloadDir()` now refuses, with code `ERR_BAD_PATH`, a remote entry whose name would place a file outside the target directory.

Nothing changes for a shop or an operator. SFTP feed delivery behaves exactly as before: password and private-key login, the upload to `<name>.part` renamed into place, the overwrite of the previous file, the creation of a missing directory chain, the connection check that writes and removes one probe file, and the same `authentication_failed`, `connection_failed`, `transfer_failed` and `target_refused` outcomes. The `SftpDeliveryAdapter` no longer passes `retries: 0` to `connect()`; it still makes exactly one connection attempt per delivery, and the delivery's own backoff does the retrying.
