import { describe, expect, it } from 'vitest';
import type { EmailMailerSendInput, TransactionalEmailSendInput } from '@endora-commerce/contracts';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import { TransactionalEmailService } from './transactional-email.service.js';

/** Issue #3029 — the unsubscribe address a sender gives a template e-mail reaches the transport, and nothing else does. */
describe('the unsubscribe address of a template e-mail', () => {
  function serviceSendingTo(sent: EmailMailerSendInput[]): TransactionalEmailService {
    return new TransactionalEmailService({
      emFactory: () => ({ findOne: async () => ({ code: 'product_review_request', languages: ['en-US'], variables: [], active: true }), count: async () => 0 }),
      contentResolver: {
        resolve: async () => ({
          subject: 'Review',
          content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text: 'How was it?' } }], zones: {} },
          source: 'default',
          version: null,
          language: 'en-US',
        }),
      },
      branding: { resolve: async () => ({ logoUrl: '', accentColor: '#000000' }) },
      embeds: { resolve: async () => ({ blocks: {}, templates: {} }) },
      defaults: new EmailDefaultsRegistry(),
      commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
      mailer: {
        send: async (message: EmailMailerSendInput) => {
          sent.push(message);
          return { status: 'sent' };
        },
      },
    } as never);
  }

  const message: TransactionalEmailSendInput = {
    code: 'product_review_request',
    to: 'b@example.com',
    messageId: 'm-1',
    salesChannelId: null,
    language: 'en-US',
    variables: {},
  };

  it('is handed to the transport as it was given', async () => {
    const sent: EmailMailerSendInput[] = [];
    const url = 'https://shop.example/consent/withdraw/one-click?token=t';
    await expect(serviceSendingTo(sent).send({ ...message, listUnsubscribe: { url } })).resolves.toEqual({ status: 'sent' });
    expect(sent[0]!.listUnsubscribe).toEqual({ url });
  });

  it('is absent from a message that was given none', async () => {
    const sent: EmailMailerSendInput[] = [];
    await serviceSendingTo(sent).send(message);
    expect(sent[0]).not.toHaveProperty('listUnsubscribe');
  });
});
