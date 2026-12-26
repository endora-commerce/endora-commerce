import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { EmailAddressRow, type EmailAddressRowProps } from '../../components/account/EmailAddressRow';

/** Issue #3174 — the account page's "Email" row, and *Send again* while the address is not verified. */

const EMAIL = 'ola@example.test';

function render(overrides: Partial<EmailAddressRowProps> = {}): string {
  return renderToString(
    <table>
      <tbody>
        <EmailAddressRow
          locale="en-US"
          email={EMAIL}
          verified={false}
          onBehalf={false}
          resendAction={async () => undefined}
          sent={false}
          failed={false}
          {...overrides}
        />
      </tbody>
    </table>,
  );
}

describe('the e-mail address row (#3174)', () => {
  it('offers the link again while the address is not verified, and says that the account works meanwhile', () => {
    const html = render();
    expect(html).toContain(EMAIL);
    expect(html).toContain('(unverified)');
    expect(html).toContain('You can use your account in the meantime.');
    expect(html).toContain('Send again');
    expect(html).toContain('<form');
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });

  it('lets a long address wrap, which stands in the row and in the answer', () => {
    expect(render({ sent: true })).toMatch(/<td class="\[overflow-wrap:anywhere\]">/);
  });

  it('a verified address has nothing to send', () => {
    const html = render({ verified: true, sent: true, failed: true });
    expect(html).toContain('(verified)');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('role=');
  });

  it("is not offered in an administrator's session on the customer's behalf", () => {
    const html = render({ onBehalf: true });
    expect(html).toContain('(unverified)');
    expect(html).not.toContain('<form');
  });

  it('announces the outcome: a request taken, naming the address, or one that failed', () => {
    expect(render({ sent: true })).toMatch(/role="status"[^>]*>We are sending a new link to ola@example\.test\./);
    expect(render({ failed: true })).toMatch(/role="alert"[^>]*>The message could not be sent\. Try again\./);
  });

  it('speaks Polish on a Polish page', () => {
    const html = render({ locale: 'pl-PL', sent: true });
    expect(html).toContain('(niezweryfikowany)');
    expect(html).toContain('Wyślij ponownie');
    expect(html).toContain('Wysyłamy nowy link na adres ola@example.test.');
  });
});
