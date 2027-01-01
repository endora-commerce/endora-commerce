/**
 * `staff_announcements`' test support (`@endora-commerce/test-kit/support`):
 * the tables of this module whose rows must not survive from one test file into
 * the next (`specs/212-staff-announcements/data-model.md` §7). Children first,
 * so a reset never trips the internal foreign keys.
 */
export const volatileTables: readonly string[] = [
  'staff_announcement_recipients',
  'staff_announcement_audience_entries',
  'staff_announcements',
];
