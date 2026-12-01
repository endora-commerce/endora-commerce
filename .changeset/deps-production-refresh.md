---
'@endora-commerce/platform': patch
'@endora-commerce/contracts': patch
'@endora-commerce/llm-client': patch
'@endora-commerce/cms-components': patch
'@endora-commerce/admin-kit': patch
'@endora-commerce/test-kit': patch
'@endora-commerce/page-builder-core': patch
'@endora-commerce/mod-i18n': patch
---

Raises the floors of third-party runtime dependencies to the versions this release is built and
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
