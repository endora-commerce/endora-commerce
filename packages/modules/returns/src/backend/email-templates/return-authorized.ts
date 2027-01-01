import type { EmailMailerSendInput } from '@endora-commerce/contracts';

/**
 * Feature 046 (US2) — email to the customer when their return/complaint case is
 * authorized: the RMA number plus return instructions.
 */
export function buildReturnAuthorizedEmail(params: {
  to: string;
  rmaNumber: string;
  returnCaseId: string;
  kind: 'return' | 'complaint';
  /** No goods of the withdrawal come back, and none are on their way (issue #905). */
  goodsNotExpected?: boolean;
  /** Issue #3777 — where to send the goods back, on one line; empty or absent: not said. */
  returnAddress?: string;
  /** Issue #3896 — who pays for sending them back, as the case stated it; absent: not said. */
  costBearer?: 'shop' | 'customer' | null;
}): EmailMailerSendInput {
  const complaint = params.kind === 'complaint';
  return {
    messageId: `return_authorized:${params.returnCaseId}`,
    to: params.to,
    subject: `Your ${params.kind} ${params.rmaNumber} was approved`,
    text: [
      `Your ${complaint ? 'complaint' : 'return request'} has been approved. Your RMA number is ${params.rmaNumber}.`,
      params.goodsNotExpected
        ? 'You have nothing to send back unless the goods have reached you or still do. In that case, write this RMA number on the package.'
        : 'Please write this RMA number on the package or the return label before sending the goods back.',
      ...(params.returnAddress ? [`Send the goods back to: ${params.returnAddress}.`] : []),
      ...(params.costBearer === 'shop' ? ['The shop pays for sending the goods back.'] : []),
      ...(params.costBearer === 'customer' ? ['You pay for sending the goods back.'] : []),
      'You can track the case from your account under Returns.',
    ].join('\n'),
    meta: { returnCaseId: params.returnCaseId, kind: 'return_authorized' },
  };
}
