/**
 * The one code of the management side (`staff_announcements:manage`): the
 * list, the editor, the published detail and withdrawal.
 */
export const MANAGE_PERMISSION = 'staff_announcements:manage';

/**
 * Who may open a read report (`specs/212-staff-announcements/` research R-13,
 * FR-015a). Today the manage code alone; kept a separate list so the report's
 * gate can change without touching the management screens — the backend's
 * `requireAdminAny([...])` on `GET /:id/report` is its twin.
 */
export const REPORT_ACCESS_PERMISSIONS: readonly string[] = ['staff_announcements:manage'];
