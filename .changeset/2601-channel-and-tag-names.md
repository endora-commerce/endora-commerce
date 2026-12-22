---
'@endora-commerce/mod-sales-channels': patch
'@endora-commerce/mod-blog': patch
---

Issue #2601: a sales channel's display name and a blog tag's name and description can be edited in every language, not only `en-US`.

- **Sales channel.** The display name has one field per language: the channel's own languages as the form holds them, every active channel's, and any language the name is already stored in. All of them stay editable, because an administrator reads a channel by its name in the admin language. One name is enough. `ChannelIdentityFormValue.name` is now a `Record<string, string>`, and the create and update requests send it as is, so a stored Polish or German name is no longer overwritten by `{ 'en-US': … }`. Bundle: `identity.name.label` → `identity.name.labelIn`; `identity.name.placeholder` is removed.
- **Blog tag.** The name and the description have one field per language the sales channels offer (`LocalizedTextFields`). A stored language no channel offers is shown read-only and kept on save. While you create a tag, the code follows the name in the admin's language. `validateTagForm` takes the name as a per-language map and refuses it when every language is blank. Bundle: `tagList.nameLabel` / `descriptionLabel` → `tagList.nameLabelIn` / `descriptionLabelIn`.
