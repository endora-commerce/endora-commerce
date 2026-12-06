---
'@endora-commerce/cms-components': patch
---

**`@endora-commerce/cms-components/styles.css` is rebuilt with Tailwind CSS 4.3.5** (was 4.3.0). No source rule changed; the differences are Tailwind's own output: zero-valued spacing utilities (`cmsc:m-0`, `cmsc:p-0`, `cmsc:mb-0`, `cmsc:inset-0`, `cmsc:left-0`, `cmsc:min-w-0` and the `[&_p]:m-0` variant) emit a literal `0` instead of `calc(var(--cmsc-spacing) * 0)`, `cmsc:rounded-full` emits `2147483647px` instead of `3.40282e38px`, and the `@supports` feature query that guards the `@layer properties` fallback tests a different CSS property value. A consumer that overrides `--cmsc-spacing` no longer affects those zero-valued utilities, which it could only ever multiply by zero.
