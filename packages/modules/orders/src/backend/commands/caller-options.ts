/**
 * The aggregate ports' caller options are the platform's since issues #1961 and
 * #2672: `@endora-commerce/platform/commands` publishes `withCallerOptions`,
 * `assertCallerSource` and `CallerOptions`, and this module's own copy is gone.
 *
 * This re-export keeps one import of `services/order-service.ts` resolving
 * while another change to that file is open; it holds no behaviour of its own.
 * Import from the platform; the file goes with that import's last reader.
 */
export { assertCallerSource, withCallerOptions, type CallerOptions } from '@endora-commerce/platform/commands';
