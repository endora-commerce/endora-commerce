// Example deployment — the checkout-section fixture (issue #2681).
//
// It stands in for the module behind a shop's own checkout section: a module
// that is not `orders` and takes the buyer's input to a placement through the
// seam `orders` publishes — `ORDER_HOOKABLE_ACTIONS.place` and the
// `extensions` of `POST /api/v1/orders` — rather than by decorating or forking
// anything. Its storefront half is a section in the shop's
// `storefront/lib/checkout/local-sections.tsx`, keyed
// `checkout_section_fixture.<localName>`; the storefront's own tests stand one
// in.
//
// **It acts only on its own slice.** `example` is the reference deployment
// many suites compose, so a placement that does not hand it
// `extensions.checkout_section_fixture` passes through untouched, and nothing
// else in the deployment can tell the module is there.

import {
  defineModuleErrorCodes,
  defineModuleManifest,
  defineModuleSettingsManifest,
} from '@endora-commerce/contracts';

export const CHECKOUT_SECTION_FIXTURE_SETTING_CODES = {
  ACTIVATION: 'checkout_section_fixture.enabled',
} as const;

/** A delivery note that contains this is refused, standing in for a rule of the shop's. */
export const CHECKOUT_SECTION_FIXTURE_VETO = 'VETO';

/** The fixture's own refusal: declared below, translated in its own bundles. */
export const checkoutSectionFixtureErrorCodes = defineModuleErrorCodes(['CHECKOUT_SECTION_FIXTURE_REFUSED']);

/**
 * An activation control, because the off state is part of what the fixture
 * shows (Principle XVII): switched off, its hook is skipped, its key is no
 * longer claimed, and a placement that still sends it is refused
 * `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.
 */
const settings = defineModuleSettingsManifest({
  moduleCode: 'checkout_section_fixture',
  groups: [{ code: 'checkout_section_fixture', name: 'Checkout section fixture' }],
  settings: [
    {
      code: CHECKOUT_SECTION_FIXTURE_SETTING_CODES.ACTIVATION,
      name: 'Checkout section fixture enabled',
      description:
        'Switches this example-deployment fixture on or off. It takes a delivery note a checkout section hands an order placement and may refuse the order for it; switched off, its hook is skipped and a placement that still sends its note is refused before anything is written.',
      groupCode: 'checkout_section_fixture',
      valueType: 'boolean',
      defaultValue: true,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'checkout_section_fixture',
  name: 'Checkout section fixture',
  description:
    'Example-deployment fixture: a beforeCommit hook on order.place that takes its own slice of the checkout extensions and may refuse the placement, so the storefront checkout extension point has a hook module in this repository.',
  version: '1.0.0',
  // The hook attaches to `orders`' action, so `orders` is a dependency:
  // composition refuses a hook module whose dependencies do not reach the
  // owner. `settings` carries the activation control.
  dependencies: ['orders', 'settings'],
  activation: { settingCode: CHECKOUT_SECTION_FIXTURE_SETTING_CODES.ACTIVATION, default: true },
  settings,
  i18n: { bundlesDir: 'i18n' },
  errorCodes: [{ code: 'CHECKOUT_SECTION_FIXTURE_REFUSED' }],
});
