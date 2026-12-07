import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { weakSecretReason } from '@endora-commerce/contracts';

/**
 * Sealing for a cookie that has to carry a secret between two requests.
 *
 * The second-factor enrolment pages hand the TOTP secret, its `otpauth://`
 * URI, the enforced-setup ticket and freshly issued recovery codes from one
 * server action to the next render, and a server action can carry nothing to
 * a redirect but a cookie. The cookie used to hold that material as plain
 * JSON: `httpOnly` keeps it from page script, not from a copy of the cookie
 * jar, a proxy that logs `Cookie` headers or a browser extension.
 *
 * **Why sealing rather than a server-side store keyed by an opaque id.** The
 * storefront has no store of its own to key into — no Redis, no session table —
 * and runs as several Next.js processes behind one address, so an in-process
 * map would lose a visitor whose second request reached another process, and a
 * new shared store is a runtime dependency and an operator input for ten
 * minutes of state. A sealed cookie keeps the flow stateless and works across
 * processes and restarts; what the browser holds is ciphertext only.
 *
 * AES-256-GCM, a fresh 12-byte IV per value, a 16-byte tag, and the cookie's
 * name as additional authenticated data, so a value sealed for one cookie is
 * refused under another. A value that was altered, sealed under another key or
 * written in the old plain form opens to `null`.
 *
 * **The key** is derived with HKDF-SHA256 from `REVALIDATE_SECRET`, the
 * storefront's one server-side secret, under a label of its own, so the derived
 * key says nothing about the shared key and the shared key is never used for
 * this directly. Rotating it drops enrolments in progress (they last ten
 * minutes) and nothing else. In production a missing, placeholder or short
 * value refuses to seal, naming the variable — `weakSecretReason`, the rule the
 * backend's boot applies to the same variable; outside production a fixed
 * development key is used when it is unset, so `next dev` works without one.
 */

const VERSION = 'v1';
const INFO = 'endora-storefront/sealed-cookie/v1';
const DEVELOPMENT_KEY_MATERIAL = 'endora-storefront-development-only-cookie-key';

function keyMaterial(): string {
  const configured = process.env['REVALIDATE_SECRET'];
  if (process.env['NODE_ENV'] !== 'production') {
    return configured !== undefined && configured !== '' ? configured : DEVELOPMENT_KEY_MATERIAL;
  }
  const reason = weakSecretReason(configured);
  if (reason !== null) {
    throw new Error(
      `REVALIDATE_SECRET is ${reason === 'unset' ? 'not set' : reason === 'placeholder' ? 'still a placeholder' : 'shorter than 32 bytes'}, ` +
        'and the storefront derives the key it seals second-factor enrolment cookies with from it. ' +
        'Generate one with `openssl rand -hex 32` and give the backend and the storefront the same value.',
    );
  }
  return configured as string;
}

function key(): Buffer {
  return Buffer.from(hkdfSync('sha256', keyMaterial(), Buffer.alloc(0), INFO, 32));
}

/** `value` as JSON, sealed for the cookie called `cookieName`. */
export function sealCookieValue(cookieName: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(cookieName, 'utf8'));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), body.toString('base64url'), tag.toString('base64url')].join('.');
}

/** The value sealed for `cookieName`, or `null` for anything this storefront did not seal for it. */
export function openCookieValue(cookieName: string, sealed: string | undefined): unknown {
  if (!sealed) return null;
  const [version, iv, body, tag, ...rest] = sealed.split('.');
  if (version !== VERSION || !iv || !body || !tag || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(cookieName, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const json = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(json) as unknown;
  } catch {
    // A tag that does not verify, a key that cannot be derived, a body that is
    // not JSON: none of them is a value this storefront sealed.
    return null;
  }
}
