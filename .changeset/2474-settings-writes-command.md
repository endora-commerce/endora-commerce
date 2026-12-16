---
"@endora-commerce/mod-settings": patch
---

A settings write runs as a Command: a value write for all channels or for chosen channels, a reset, and a setting group create, change or delete. The write and its audit-log entries commit together, so a write that is refused or fails records nothing. The action names, the objects, the recorded state and the number of entries are unchanged: one entry for an all-channels write or reset, one per channel for a per-channel write or reset, and one each for a group rename and a change of a group's channels. Each entry now names the operator the Command Bus resolves from the request, with the request's IP address, user agent and request id, as every admin Command entry does; the actor a caller passes to `SettingsAdminService` is carried on the `settings.value_changed` event only. `SettingsAdminService` takes the Command Bus as its fourth constructor argument, in place of the optional audit-log writer it took there.
