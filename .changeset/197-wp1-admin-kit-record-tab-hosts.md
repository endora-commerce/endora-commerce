---
"@endora-commerce/admin-kit": minor
---

`useRecordTabZone` reads a record-tab host's reserved ids from its declaration, and a contributed
tab names its module in the DOM (`specs/197-universal-record-tabs/`, WP-1). Additive.

- `useRecordTabZone(zone, props, options)` reserves `RECORD_TAB_HOSTS[zone].reservedIds` from
  `@endora-commerce/contracts` itself: a contribution claiming one of those ids is not drawn, even
  when the host passes no `reservedIds` option. The `reservedIds` option stays and now adds ids
  beyond the declaration's; a host that passes its full tab list there keeps working unchanged.
- `TabItem` gains an optional `module`, which `Tabs` and `RecordTabs` draw as `data-module` on the
  tab button. Spread a `RecordTabZoneItem`'s `module` into the item to mark a contributed tab.
- `renderPanel(id)` wraps the contributed panel in a plain `<div data-module="<module>">`, so the
  panel names its origin too.
