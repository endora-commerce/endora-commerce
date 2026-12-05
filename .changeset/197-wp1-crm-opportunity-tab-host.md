---
"@endora-commerce/mod-crm": patch
---

The Opportunity screen's tab strip takes its reserved ids from its record-tab host declaration
(`RECORD_TAB_HOSTS['opportunity.detail.tabs']` in `@endora-commerce/contracts`) instead of passing
them to `useRecordTabZone` (`specs/197-universal-record-tabs/`, WP-1). A contributed tab's button
now carries `data-module="<module>"`. Nothing else changes: the zone's name and props, the place of
contributed tabs (after Events, before Notes), `?tab=` handling and the `tasks` module's *Tasks*
tab, id `tasks` included, are as before.
