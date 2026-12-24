import { Migration } from '@mikro-orm/migrations';

/** The action of the entry the provisioning writes: its status is the default, not a decision. */
const PROVISIONING = 'organization.personal.provision';

/** A personal organization that is not charged VAT, as `o`. */
const EXEMPT_PERSON = `o."is_personal" and o."vat_status" = 'vat_exempt'`;

/**
 * Whether an operator or an integration set `o`'s VAT status. An entry names the
 * fields it changed; one written up to 0.110 holds the whole organization before
 * and after instead, so there the two statuses differ.
 */
const DECIDED = `exists (
      select 1 from "audit_log_entries" a
       where a."object_type" = 'organization'
         and a."object_id" = o."id"::text
         and a."action" <> '${PROVISIONING}'
         and (a."state_after" -> 'changedFields' @> '["vatStatus"]'::jsonb
              or a."state_before" ->> 'vatStatus' <> a."state_after" ->> 'vatStatus')
    )`;

/**
 * A private person is charged VAT like any other buyer, so an existing personal
 * organization becomes `vat_payer`, as a new one is provisioned.
 *
 * One whose status an operator or an integration set stays `vat_exempt`; the
 * audit log says which. Baskets and open quotes read the status when they are
 * shown, so they follow; a placed order keeps the rate stored on its lines.
 *
 * A second run finds nothing to change.
 */
export class Migration20261224T141309OrganizationsPersonalVatStatus extends Migration {
  override async up(): Promise<void> {
    const changed = (await this.execute(`
      update "organizations" o
         set "vat_status" = 'vat_payer', "updated_at" = now()
       where ${EXEMPT_PERSON} and not ${DECIDED}
       returning o."deleted_at";`)) as Array<{ deleted_at: unknown }>;
    const left = (await this.execute(
      `select o."id" from "organizations" o where ${EXEMPT_PERSON} and o."deleted_at" is null;`,
    )) as unknown[];
    // A deleted account is changed as well, and counted in neither number.
    const active = changed.filter((row) => row.deleted_at === null).length;
    console.warn(
      `[organizations] VAT status of private persons: ${active} personal organization(s) changed from ` +
        `vat_exempt to vat_payer, ${left.length} left vat_exempt because an operator or an integration set it.`,
    );
  }

  /** Nothing to undo: which rows were `vat_exempt` by default is not recorded, and an earlier release reads both values. */
  override async down(): Promise<void> {}
}
