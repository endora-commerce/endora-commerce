import * as webPush from 'web-push';

/** The functions of `web-push` this module calls. */
type WebPushFunctions = Pick<typeof webPush, 'sendNotification' | 'generateVAPIDKeys'>;

/**
 * `web-push` 4 is an ES module with named exports and no default one; 3 is CommonJS, whose
 * functions Node offers only on the default export. The peer range asks for 4, but pnpm keeps a
 * peer it installed by itself at the version the lockfile names, so an instance upgraded from an
 * older release can still hold 3. A named or a default import would stop `migrate` and every
 * process of the instance on one of the two; the namespace import links with both.
 */
const functions = ('default' in webPush ? webPush.default : webPush) as WebPushFunctions;

export const sendNotification = functions.sendNotification;
export const generateVAPIDKeys = functions.generateVAPIDKeys;
