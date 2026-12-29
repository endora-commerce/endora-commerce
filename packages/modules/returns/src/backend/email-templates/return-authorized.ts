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
  /** Withdrawn from before the order was completed, and no goods are on their way back (issue #905). */
  goodsNotExpected?: boolean;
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
      'You can track the case from your account under Returns.',
    ].join('\n'),
    meta: { returnCaseId: params.returnCaseId, kind: 'return_authorized' },
  };
}
