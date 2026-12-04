import { defineColumnExtension } from '@endora-commerce/platform/kernel';

/**
 * One column this overlay module adds to `organizations`
 * (`specs/190-overlay-full-modules/` FR-065 – FR-066, #1853): when the
 * organization's last note was written.
 *
 * It is here so an overlay declarer has a real subject in this repository — the
 * generated step at the head of this module's migration block, ledger rows under
 * its id, the column kept `orphaned` by its hard uninstall
 * (`test/integration/_lifecycle/overlay-tables.integration.test.ts`) and the
 * `column-extension` divergence entry — and a guarded column on an admin read
 * (issue #2112). Nullable, with no default, so it changes nothing an
 * organization write sees. On the organizations admin detail and list reads it
 * is served only to an administrator who asks with
 * `?extensions=overlay_notes_fixture` and holds `overlay_notes_fixture:read`,
 * the module's own code; for anyone else the key is absent and the column is not
 * queried, and without the parameter the reads are unchanged
 * (`test/contract/organizations/overlay-column-read-permission.contract.test.ts`).
 */
export const overlayNotesFixtureOrganizationColumns = defineColumnExtension({
  host: 'organizations',
  module: 'overlay_notes_fixture',
  adminReads: true,
  readPermission: 'overlay_notes_fixture:read',
  columns: {
    lastNoteAt: { type: 'timestamptz', nullable: true },
  },
});
