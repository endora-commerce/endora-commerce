---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-organizations": minor
---

**Breaking.** `parentId` and `path` of an organization name only the organizations the sales representative reaches, in the answers of the list, of `GET /api/v1/admin/organizations/:id` and of every write on an organization. Answers to a platform administrator, and to a representative who reaches the whole tree, do not change.

- An organization whose parent is out of reach has `parentId: null` and `parentOutOfReach: true`. A root has `parentId: null` alone.
- `path` leaves out the organizations out of reach, so it starts at the topmost organization the representative reaches and always ends with the organization itself.

A client that tells a root by `parentId: null`, or reads the depth or the root of the tree off `path`, checks `parentOutOfReach` first. `GET /api/v1/admin/organizations/:id/ancestors` names the organizations above that are out of reach.
