'use client';

import { useEffect } from 'react';
import { FORGET_FLASH, type Flash } from '../lib/flash';

/**
 * Drops the cookie of a one-time notice once the browser shows it. Rendered beside the notice.
 *
 * A request of its own rather than a server action: an action that changes a cookie renders the page
 * again, and the notice would go before anyone read it. A failure is ignored: the notice may then
 * show once more, until its cookie expires.
 */
export function ForgetFlash({ name }: { name: Flash }): null {
  useEffect(() => {
    void fetch(FORGET_FLASH[name], { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => undefined);
  }, [name]);
  return null;
}
