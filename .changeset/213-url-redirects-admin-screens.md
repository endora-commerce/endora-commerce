---
'@endora-commerce/mod-url-redirects': minor
---

The admin screens for URL redirects replace the placeholder pages of the rule list and the new-rule form.

- **Rules** (`/url-redirects`) lists the redirects with every filter of `GET /rules`, a search, a sort by source, hits, last hit or creation, and bulk turn on, turn off and delete. Each row shows its health and whether the last compile serves it to everyone or only to signed-in buyers who may see the target. The origins kept by products and blog are read-only.
- **The rule form** (`/url-redirects/new`, `/url-redirects/:id`) checks the rule live through `POST /rules/validate`, lists the refusals and warnings, offers to confirm hiding a live page and to flatten a chain, names a loop's rules by source and language, and saves with the rule's version. An entity target is picked with the admin kit's pickers, the global search for a type it offers, or by id.
- **Status per channel** (`/url-redirects/status`) shows each channel's last compile, its counts against the limits and its warnings, linking to their rules.
- The package now declares `lucide-react` and `react-router-dom` as optional peers, beside `react`, for its admin layer.

The not-found log and the tester keep their placeholder pages.
