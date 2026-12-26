import { describe, expect, it, vi } from 'vitest';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import { TransactionalEmailService } from './transactional-email.service.js';

/** Issue #3269 — an order confirmation is not lost because the links of a product card in it could not be looked up. */
describe('a failed lookup of the product links', () => {
  it('sends the message without those links, and reports the failure', async () => {
    const sent: Array<{ html: string; text: string }> = [];
    const onCatalogLinksFailure = vi.fn();
    const down = new Error('catalogue down');
    const service = new TransactionalEmailService({
      emFactory: () => ({ findOne: async () => ({ code: 'order_confirmation', languages: ['en-US'], variables: [], active: true }), count: async () => 0 }),
      contentResolver: {
        resolve: async () => ({
          subject: 'Order',
          content: {
            root: { props: {} },
            content: [
              { type: 'transactional_emails.EmailText', props: { id: 't', text: 'Thank you for your order' } },
              { type: 'catalog.EmailProductCard', props: { id: 'p', productId: 'p1', productSlug: 'drill', title: 'Drill', ctaLabel: 'View', href: 'http://localhost:3000/p/drill' } },
            ],
            zones: {},
          },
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
        send: async (message: { html: string; text: string }) => {
          sent.push(message);
          return { status: 'sent' };
        },
      },
      catalogLinks: () => Promise.reject(down),
      onCatalogLinksFailure,
    } as never);

    const outcome = await service.send({
      code: 'order_confirmation', to: 'b@example.com', messageId: 'm-1', salesChannelId: null, language: 'en-US', variables: {},
    } as never);

    expect(outcome).toEqual({ status: 'sent' });
    expect(sent).toHaveLength(1);
    for (const part of [sent[0]!.html, sent[0]!.text]) {
      expect(part).toContain('Thank you for your order');
      expect(part).toContain('Drill');
      expect(part).not.toContain('/p/drill');
    }
    expect(onCatalogLinksFailure).toHaveBeenCalledExactlyOnceWith(down);
  });
});
