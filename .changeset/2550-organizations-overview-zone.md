---
"@endora-commerce/mod-organizations": minor
---

The organization screen's Overview tab renders the admin zone `organization.detail.overview`
directly under the moderation panel, handing each contribution the organization's id, the screen's
save session and its current status. The status follows the screen: after **Approve**, **Reject**,
**Block** or **Unblock** the organization is read again and the zone renders with the new status.
A contribution is a section of the tab's card. A contribution that joins the screen's one Save
marks the Overview tab, not Commerce, while it holds a change, and **Show** in the save summary
finds its field there. Without a contribution the Overview tab is unchanged.
