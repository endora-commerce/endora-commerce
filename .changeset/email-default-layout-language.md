---
"@endora-commerce/email-components": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-i18n": patch
---

The default footer of the store's e-mails is in the language of the e-mail: a Polish e-mail no
longer ends with an English sentence. Its words are two new `core` texts,
`emailComponents.defaultFooter.reason` and `emailComponents.defaultFooter.unsubscribe`, so they
follow every enabled language and can be changed under Translations. A footer that an operator has
written is left as it is. The plain-text part starts with the shop's name instead of `[Logo]`, and
with neither while the shop has no name. The alternative text of the default header's logo is the
shop's name too.
