/**
 * The name this storefront gives the platform it runs on (issue #2623).
 *
 * Every page carries `<meta name="generator" content="Endora Commerce">` and
 * every response `X-Powered-By: Endora Commerce`, so the usual
 * technology-detection tools recognise the shop. Nothing is sent anywhere: the
 * marker is read from the public page by whoever crawls it.
 *
 * **No version, on purpose.** A release number on every page would let anyone
 * list the shops still running a release with a known defect.
 *
 * `STOREFRONT_GENERATOR_MARKER` switches both off. It is read when the
 * storefront is **built**: `next.config.js` turns it into the header, which Next
 * fixes at build time, and passes the same value to the pages through its
 * `env` key, so the tag and the header cannot disagree on a running shop.
 *
 * `.mjs` for the reason `./env.mjs` gives: `next.config.js` imports it.
 */

/** The input that switches the marker off. */
export const GENERATOR_MARKER_VAR = 'STOREFRONT_GENERATOR_MARKER';

/** What the tag and the header say. */
export const GENERATOR_NAME = 'Endora Commerce';

const SWITCHED_OFF = new Set(['off', 'false', '0', 'no']);

/**
 * The marker for this value of {@link GENERATOR_MARKER_VAR}: the platform's
 * name, or `null` when the deployment switched it off.
 *
 * @param {string | undefined} value
 * @returns {string | null}
 */
export function generatorMarker(value) {
  if (value !== undefined && SWITCHED_OFF.has(value.trim().toLowerCase())) return null;
  return GENERATOR_NAME;
}
