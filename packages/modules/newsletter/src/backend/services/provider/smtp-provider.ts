import nodemailer, { type Transporter } from 'nodemailer';
import type { NewsletterSendMessage, NewsletterSendProvider } from '@endora-commerce/contracts';
import {
  OutboundDestinationRefusedError,
  resolveOutboundHost,
  type OutboundGuardOptions,
} from '@endora-commerce/platform/http';

export interface SmtpProviderConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  /** Decrypted secret (from Settings `secret` value type). */
  password: string;
}

export interface SmtpProviderOptions {
  /** How the SMTP host is judged; the deployment's resolver and allow-list unless given. */
  destination?: Omit<OutboundGuardOptions, 'schemes'>;
}

/** What `verify` answers for a host that is not a public address. */
const DESTINATION_NOT_ALLOWED = 'destination not allowed';

/**
 * Bulk SMTP provider (feature 048, research R7). Built on the already-present
 * `nodemailer`, it reaches Amazon SES (SMTP interface), Mailgun, Postmark, or
 * any relay. This transport is OWNED by the newsletter module and is
 * independent of the transactional `email` module's mailer. Throughput
 * throttling is applied by the BullMQ send-worker limiter, not here.
 *
 * The host comes from an operator-configured credential, and the password is
 * sent to it: before each connection the host is resolved through the
 * platform's outbound guard, refused unless every address is public or
 * allow-listed, and the connection goes to the checked address, with the name
 * kept for TLS.
 */
export class SmtpProvider implements NewsletterSendProvider {
  constructor(
    private readonly config: SmtpProviderConfig,
    private readonly options: SmtpProviderOptions = {},
  ) {}

  private async transport(): Promise<Transporter> {
    const [first] = await resolveOutboundHost(this.config.host, this.options.destination ?? {});
    const address = first?.address ?? this.config.host;
    const isLiteral = this.config.host.replace(/^\[|\]$/g, '').toLowerCase() === address.toLowerCase();
    return nodemailer.createTransport({
      host: address,
      port: this.config.port,
      secure: this.config.secure,
      auth: this.config.username ? { user: this.config.username, pass: this.config.password } : undefined,
      ...(isLiteral ? {} : { tls: { servername: this.config.host } }),
    });
  }

  async send(msg: NewsletterSendMessage): Promise<{ providerMessageId?: string }> {
    const from = msg.fromName ? `"${msg.fromName}" <${msg.fromEmail}>` : msg.fromEmail;
    const transport = await this.transport();
    const info = await transport.sendMail({
      from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      messageId: msg.messageId,
      headers: msg.headers,
    });
    return { providerMessageId: info.messageId ?? msg.messageId };
  }

  async verify(): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      await (await this.transport()).verify();
      return { ok: true };
    } catch (err) {
      if (err instanceof OutboundDestinationRefusedError && err.reason !== 'unresolved') {
        return { ok: false, error: DESTINATION_NOT_ALLOWED };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
