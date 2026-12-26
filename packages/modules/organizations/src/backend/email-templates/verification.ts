import type { EmailMailerSendInput } from '@endora-commerce/contracts';

export interface BuildVerificationEmailInput {
  customerAccountId: string;
  recipientEmail: string;
  organizationName: string;
  /** `verifyLinkOf`'s. */
  verifyUrl: string;
}

/**
 * Verification email for first-time organization registration (FR-001).
 */
export function buildVerificationEmail(input: BuildVerificationEmailInput): EmailMailerSendInput {
  const text = [
    `Welcome to the B2B platform.`,
    ``,
    `Organization "${input.organizationName}" was registered.`,
    ``,
    `Verify your email address by opening this link:`,
    input.verifyUrl,
    ``,
    `If you did not register, you can ignore this message.`,
  ].join('\n');

  return {
    messageId: `email_verification:${input.customerAccountId}`,
    to: input.recipientEmail,
    subject: `Verify your email — ${input.organizationName}`,
    text,
    meta: {
      kind: 'email_verification',
      customerAccountId: input.customerAccountId,
      organizationName: input.organizationName,
    },
  };
}
