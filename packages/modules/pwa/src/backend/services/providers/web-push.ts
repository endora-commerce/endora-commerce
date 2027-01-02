import * as webPush from 'web-push';

/**
 * The functions of `web-push` this module calls, as it calls them. Written out, so that the
 * published declarations name no type of the package: a consumer would then owe its `@types`.
 */
interface WebPushFunctions {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string } },
  ): Promise<unknown>;
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
}

/**
 * `web-push` 4 is an ES module with named exports and no default one; 3 is CommonJS, whose
 * functions Node offers only on the default export. The peer range asks for 4, but pnpm keeps a
 * peer it installed by itself at the version the lockfile names, so an instance upgraded from an
 * older release can still hold 3. A named or a default import would stop `migrate` and every
 * process of the instance on one of the two; the namespace import links with both.
 */
const functions: WebPushFunctions = 'default' in webPush ? (webPush.default as typeof webPush) : webPush;

export const sendNotification = functions.sendNotification;
export const generateVAPIDKeys = functions.generateVAPIDKeys;
