---
'@endora-commerce/mod-url-redirects': minor
---

The admin screens for URL redirects replace the placeholder pages of the rule list and the new-rule form.

- **Rules** (`/url-redirects`) lists the redirects with every filter of `GET /rules`, a search, a sort by source, hits, last hit or creation, and bulk turn on, turn off and delete. The filters, search and sort stay in the page address. Each row shows its health, and a rule served only to signed-in buyers who may see the target is marked so. An entity target shows its address in each language, also when the administrator may not see the entity. The rows kept by products and blog are read-only: they can be neither opened nor selected. When a health filter or the products and blog rows answer an empty page that still has more to read, the list reads on by itself, up to 20 further requests, and then offers *Search further* rather than saying nothing matches.
- **The rule form** (`/url-redirects/new`, `/url-redirects/:id`) checks the rule live through `POST /rules/validate`, shows a refusal about one field at that field and lists the rest with the warnings, offers to confirm hiding a live page and to flatten a chain, names a loop's rules by source and language, and saves with the rule's version. An entity target's type is one of those `GET /target-entity-types` lists, and the entity is picked with the admin kit's pickers, the global search for a type it offers, or by id.
- **Status per channel** (`/url-redirects/status`) shows each channel's last compile, its counts against the limits and its warnings, each linking to its rule by the rule's source and language.
- The package now declares `lucide-react` and `react-router-dom` as optional peers, beside `react`, for its admin layer.

The not-found log and the tester keep their placeholder pages.
