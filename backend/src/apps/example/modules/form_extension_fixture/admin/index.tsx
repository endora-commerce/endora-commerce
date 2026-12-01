import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';

/**
 * `form_extension_fixture`'s admin layer (`specs/193-admin-form-extensions/`
 * WP-G, T075; `contracts/field-slots.md` §1, `field-rules.md` §4): two slot
 * fields on the organization forms and one behaviour. No screen, so no route,
 * sidebar entry or palette action: the fields render inside `organizations`'
 * own forms, and only while this module is effectively present.
 *
 *  - `customerNumber` — after the tax ID on *New organization*, and at the end
 *    of the fulfilment section of the Organization page (one wire key, two
 *    disjoint forms, one type);
 *  - `dispatchPolicy` — after `fulfilmentStrategy` on the Organization page,
 *    which the manifest hides there: the slot renders in the core field's
 *    place (the replacement pattern);
 *  - the tax ID's input mask on *New organization*.
 *
 * Labels and help are this module's own bundle keys. It is in
 * `admin/src/deployments/example.generated.ts` and in no other registry.
 */
export const contributions: AdminContributions = {
  fields: [
    {
      fieldSet: 'organization',
      forms: ['organization.create'],
      key: 'customerNumber',
      type: 'string',
      anchor: { field: 'taxId', position: 'after' },
      weight: 0,
      labelKey: 'forms.customerNumber.label',
      helpKey: 'forms.customerNumber.help',
      component: () => import('./fields/CustomerNumberField.js'),
    },
    {
      fieldSet: 'organization',
      forms: ['organization.edit'],
      key: 'customerNumber',
      type: 'string',
      anchor: { section: 'fulfilment', position: 'end' },
      weight: 0,
      labelKey: 'forms.customerNumber.label',
      helpKey: 'forms.customerNumber.help',
      component: () => import('./fields/CustomerNumberField.js'),
    },
    {
      fieldSet: 'organization',
      forms: ['organization.edit'],
      key: 'dispatchPolicy',
      type: 'enum',
      anchor: { field: 'fulfilmentStrategy', position: 'after' },
      weight: 0,
      labelKey: 'forms.dispatchPolicy.label',
      helpKey: 'forms.dispatchPolicy.help',
      component: () => import('./fields/DispatchPolicyField.js'),
    },
  ],
  fieldBehaviours: [
    {
      target: 'organization.taxId',
      forms: ['organization.create'],
      behaviour: () => import('./behaviours/tax-id-mask.js'),
    },
  ],
};
