---
"@endora-commerce/mod-newsletter": minor
---

Links to products and categories in campaigns and automations open the page of their sales channel, in their language, and of the default channel when they have none. `NewsletterContentService.render` is asynchronous and takes `salesChannelId`. The links are looked up once a minute for a mailing and not for every recipient; `renderPreview` always looks them up.
