---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-tasks": patch
"@endora-commerce/mod-staff-announcements": patch
---

Add `useFocusFirstInvalid` to `@endora-commerce/admin-kit/lib`: after a refused submit it moves the
focus to the first field marked `aria-invalid="true"` inside the form, so a screen-reader user hears
that field's name and error and the cursor is where the fix is typed (WCAG 3.3.1, 4.1.3).

```tsx
const invalid = useFocusFirstInvalid<HTMLFormElement>();
// <form ref={invalid.containerRef} onSubmit={…}> … call invalid.refuse() where the submit stops
```

`refuse()` takes effect after the render that marks the fields. Pass a ref you already hold as the
optional argument to reuse it as the container.

`@endora-commerce/mod-tasks` and `@endora-commerce/mod-staff-announcements` use it instead of their
own private copies; their forms behave as before. No existing export changes.
