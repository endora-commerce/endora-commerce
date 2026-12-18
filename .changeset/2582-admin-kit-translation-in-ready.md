---
"@endora-commerce/admin-kit": minor
---

`TranslateIn`, which `useTranslationIn(scope, language)` returns, also answers `answering`, the
language whose bundle answers now (English while the requested language loads or when it cannot be
read), and `ready`, true once that is the requested language. A canvas that has to match the PDF
draws its built-in wording until `ready`: `const t = useTranslationIn('acme', language);` then
`t.ready ? t('heading') : builtInHeading`.
