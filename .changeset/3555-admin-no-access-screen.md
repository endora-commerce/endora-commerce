---
"@endora-commerce/admin-shell": minor
"@endora-commerce/mod-i18n": minor
"@endora-commerce/mod-quote_requests": patch
---

A screen that the operator's role may not open no longer reads "Page not found". It now says that the role lacks a permission. It names that permission by the label the role editor shows, or each one when any of several opens the screen, and tells the operator to ask an administrator who manages roles. An address that exists nowhere still says "Page not found". So does a screen of a module that is switched off or not installed (#3555).
