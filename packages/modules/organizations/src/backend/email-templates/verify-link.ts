/**
 * The address of the storefront's `/verify` page (`app/(auth)/verify/page.tsx`)
 * for one token: what the three e-mails that ask for an address to be verified
 * link to. It holds the raw token, so it goes into the message and nowhere
 * else: never into `meta`, which the delivery log keeps.
 */
export interface VerifyLinkInput {
  readonly rawToken: string;
  readonly storefrontBaseUrl: string;
  /**
   * Puts the storefront language prefix on the page path (feature 167, FR-034):
   * `storefrontPagePathFor` bound to the channel and the e-mail's language.
   */
  readonly pagePath: (path: string) => string;
}

export function verifyLinkOf(input: VerifyLinkInput): string {
  const base = input.storefrontBaseUrl.replace(/\/+$/, '');
  return `${base}${input.pagePath(`/verify?token=${encodeURIComponent(input.rawToken)}`)}`;
}
