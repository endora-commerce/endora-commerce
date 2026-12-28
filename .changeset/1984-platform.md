---
"@endora-commerce/platform": minor
---

**Breaking.** A merge of two organizations or two projects is refused with `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE` ("nothing says what a merge does with …") while a module that is on holds an undeclared reference in a table of an overlay module, or in a side table (`extends`) on the merged record whose key has another name than `organizationId` or `projectId`. Both were left out before, and their rows stayed on the archived record without a word. The refusal's `details.references` names the module, the entity and the property of each (#1984).

Declare the table in `merge.participates` of the module's `manifest.ts`. For a table of an organization:

```ts
merge: {
  participates: [
    { host: 'organization', key: 'my-notes', references: [{ entity: 'MyNote', property: 'organizationId', disposition: 'kept' }] },
  ],
},
```

For a table of a project:

```ts
merge: {
  participates: [
    { host: 'project', key: 'my-project-notes', references: [{ entity: 'MyProjectNote', property: 'projectId', disposition: 'kept' }] },
  ],
},
```

`kept` leaves the rows on the archived record, as before. A disposition that moves them also needs a `phase` and a participant registered with `ctx.merge.participate`.
