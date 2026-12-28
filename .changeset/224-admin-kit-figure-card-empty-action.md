---
"@endora-commerce/admin-kit": minor
---

Analytics figures can say more when they are empty and sit under a section heading of their own:

- `FigureCard` takes an optional `emptyAction`, drawn under the empty message and nowhere else — a link to where the figure is set up, for one — and an optional `headingLevel` (`2` by default, `3` for a figure under a section heading).
- `useChartColors()` also answers `surface` (the card colour, for the hairline between stacked segments) and `success`, `danger`, `warn` and `info`, read from the theme's status tokens, so a chart can colour outcomes without fixed colours. The five fields are required: code that builds a `ChartColors` object itself, rather than taking it from `useChartColors()`, has to add them.
