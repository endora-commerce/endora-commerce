import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

export const shipmentsSettingsManifest = defineModuleSettingsManifest({
  moduleCode: 'shipments',
  groups: [{ code: 'shipments', name: 'Shipments' }],
  settings: [
    {
      code: 'shipments.enabled',
      name: 'Shipments enabled',
      description:
        'Switches shipment creation, carrier updates and shipment history on or off. Nothing is deleted while it is off.',
      groupCode: 'shipments',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      // Issue #3121 — read for the order's channel and judged when the e-mail is sent: the settings
      // store validates no list item.
      code: 'shipments.created_email_recipients',
      name: 'Shipment e-mail recipients',
      description:
        "Up to 10 addresses that get a copy of each shipment e-mail to a customer. These people see the customer's data in it.",
      groupCode: 'shipments',
      valueType: 'string_list',
      defaultValue: [],
    },
  ],
});

/**
 * Shipments module (feature 035) — the Shipment entity and its
 * generate/receive lifecycle. The delivery-side twin of `payments`.
 *
 * Generating is also retrying (FR-024): a second call after a failure appends
 * attempt n+1 and asks the carrier for it. The separate retry route that used
 * to sit beside it was deleted by issue #257 — it opened the row and asked
 * nobody.
 *
 * The shipping-method *catalog* (adapter registry, reconciler, eligibility)
 * lives in the sibling `delivery_methods` module; this module owns the
 * first-class Shipment record and the `receive_shipment` ingress. Since feature
 * 072 (T124) it registers its own services and routes through `backend.ts`;
 * before that `orders/plugin.ts` constructed and mounted them, which is why
 * switching this module off used to do nothing. No install/uninstall hook —
 * schema is owned by migration 052.
 */
export const manifest = defineModuleManifest({
  id: 'shipments',
  docs: { dir: 'docs' },
  // Issue #884 — the bundle carries the settings group's translated heading.
  i18n: { bundlesDir: 'i18n' },
  name: 'Shipments',
  description: 'Shipment record and the order_created / shipment_created / receive_shipment lifecycle.',
  version: '1.0.0',
  // Feature 075 Phase C — `customer_accounts` joins the three that were already
  // here: the shipment-created e-mail resolves its recipient over
  // `customerAccountReadPort` instead of reading the `CustomerAccount` entity.
  dependencies: [
    'customer_accounts',
    'delivery_methods',
    'orders',
    'transactional_emails',
  ],
  // Feature 073 (Constitution XVII) — the operator's activation control. It
  // only became real in T124: until this module registered its own routes there
  // was no seam for a gate to sit on.
  activation: { settingCode: 'shipments.enabled', default: true },
  /**
   * Issue #637 (#86) — the module's first code. Both raise sites refuse a write
   * because a shipment was already generated successfully: generating again
   * (`ShipmentService.createShipment`, token `generate`) and the
   * `receive_shipment` ingress marking it failed (`ReceiveShipmentHandler`,
   * token `mark_failed`). One state, so one code; the token picks the
   * sentence. The noun is the shipment, which this module owns.
   */
  errorCodes: [{ code: 'SHIPMENT_ALREADY_GENERATED', tokens: ['generate', 'mark_failed'] }],
  settings: shipmentsSettingsManifest,
  // Feature 047 — admin-editable transactional email owned by this module.
  transactionalEmails: [
    {
      code: 'shipment_created',
      name: 'Shipment created',
      group: 'shipments',
      variables: [{ key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' }],
    },
  ],
});
