---
"@endora-commerce/cli": minor
---

The deployment examples `endora new` writes send response headers. `deploy/Dockerfile.admin` serves
the admin bundle with `Content-Security-Policy` (scripts from the admin's own origin only, the API
origin the bundle was built against filled in at image build, `frame-ancestors 'none'`),
`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and
`Referrer-Policy: strict-origin-when-cross-origin`. `deploy/nginx.example.conf` and
`deploy/nginx.paths.example.conf` send `Strict-Transport-Security: max-age=31536000` from every
`server` block, on HTTPS connections only, through a `map` on `$https`. Files an existing instance
was created with are not rewritten; the 0.115.0 upgrade notes show the lines to copy.
