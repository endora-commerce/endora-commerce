import {
  renderHtml,
  renderPlain,
  type ContactFormSubmission,
  type MessageNodes,
  type MessageValues,
} from '@endora-commerce/contracts';

/**
 * Feature 169 (data-model §3.3) — the e-mail a contact-form submission becomes, composed in
 * memory and handed to the mailer; nothing here is stored.
 *
 * The subject is a fixed sentence naming the channel and nothing the shopper typed: the
 * mailer's delivery record keeps the subject, and the owner's "no database storage" forbids
 * putting submitted text there. Everything the shopper typed is in the body only, escaped in
 * the HTML alternative.
 *
 * A sentence may carry formatting tags (spec 206, FR-039): the translator answers it as nodes,
 * and this file renders them — `<strong>`, `<em>` and every text and value escaped in the HTML
 * part, the words alone in the text part and the subject. No markup is ever taken from the
 * translation, and nothing here supplies a link address, so a link renders as its text.
 */
export type ContactFormTranslate = (key: string) => Promise<MessageNodes>;

/** One sentence, rendered for both parts. */
interface Sentence {
  readonly text: string;
  readonly html: string;
}

export interface ContactFormMail {
  subject: string;
  text: string;
  html: string;
}

/** The single-line fields, in the block's render order, before the choice. */
const LEADING_FIELDS = ['name', 'email', 'phone', 'company', 'subject'] as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function composeContactFormMail(input: {
  submission: ContactFormSubmission;
  channelName: string;
  translate: ContactFormTranslate;
}): Promise<ContactFormMail> {
  const { submission, channelName, translate } = input;
  const t = async (key: string, values?: MessageValues): Promise<Sentence> => {
    const nodes = await translate(`contactForm.mail.${key}`);
    return { text: renderPlain(nodes, values), html: renderHtml(nodes, values) };
  };
  /** What the shopper typed or chose: never a translation, always escaped as a whole. */
  const typed = (value: string): Sentence => ({ text: value, html: escapeHtml(value) });

  const subject = (await t('subject', { channel: channelName })).text;
  const heading = await t('heading', { channel: channelName });

  const rows: Array<{ label: Sentence; value: string }> = [];
  for (const key of LEADING_FIELDS) {
    const value = submission[key];
    if (typeof value === 'string' && value !== '') rows.push({ label: await t(`field.${key}`), value });
  }
  if (submission.choice !== undefined && submission.choiceLabel !== undefined) {
    rows.push({ label: typed(submission.choiceLabel), value: submission.choice });
  }

  const messageLabel = await t('field.message');
  const consents = [
    await t('consent.privacy'),
    await t(submission.marketingConsent === true ? 'consent.marketing.yes' : 'consent.marketing.no'),
  ];
  const page = submission.pagePath ? { label: await t('page'), value: submission.pagePath } : null;
  const replyHint = await t('replyHint');

  const text = [
    heading.text,
    '',
    ...rows.map((row) => `${row.label.text}: ${row.value}`),
    '',
    `${messageLabel.text}:`,
    submission.message,
    '',
    ...consents.map((line) => line.text),
    ...(page ? [`${page.label.text}: ${page.value}`] : []),
    '',
    replyHint.text,
  ].join('\n');

  const cell = 'padding:4px 12px 4px 0;vertical-align:top;';
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#15202b;">',
    `<p style="margin:0 0 16px;font-size:16px;"><strong>${heading.html}</strong></p>`,
    rows.length > 0
      ? `<table role="presentation" style="border-collapse:collapse;margin:0 0 16px;">${rows
          .map(
            (row) =>
              `<tr><th scope="row" style="${cell}text-align:left;font-weight:600;">${row.label.html}</th>` +
              `<td style="${cell}">${escapeHtml(row.value)}</td></tr>`,
          )
          .join('')}</table>`
      : '',
    `<p style="margin:0 0 4px;font-weight:600;">${messageLabel.html}</p>`,
    `<p style="margin:0 0 16px;white-space:pre-wrap;">${escapeHtml(submission.message)}</p>`,
    ...consents.map((line) => `<p style="margin:0;">${line.html}</p>`),
    page ? `<p style="margin:8px 0 0;">${page.label.html}: ${escapeHtml(page.value)}</p>` : '',
    `<p style="margin:16px 0 0;color:#5b6773;">${replyHint.html}</p>`,
    '</div>',
  ].join('');

  return { subject, text, html };
}
