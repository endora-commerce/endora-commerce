import { RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING } from '../../email-templates/transactional-defaults.js';

/**
 * The acknowledgement of a withdrawal as plain text (issue #905, owner ruling of 2026-12-29): what
 * the operator is offered to send or print when the e-mail cannot go out. The wording the e-mail
 * comes with, in the statement's language — Polish for a Polish one, English for any other — with
 * its `{{if name}}…{{/if}}` and `{{var name}}` filled from the same variables the e-mail gets. A
 * line whose condition does not hold is left out.
 *
 * It is the platform's wording, not a version of the e-mail the shop may have edited: that one is
 * rendered by `transactional_emails`, which publishes no rendering for another module to call.
 */
export function acknowledgementPlainText(
  language: string,
  variables: Readonly<Record<string, string>>,
): { language: 'en-US' | 'pl-PL'; subject: string; text: string } {
  const tag = language.toLowerCase().split('-')[0] === 'pl' ? 'pl-PL' : 'en-US';
  const wording = RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_WORDING[tag];
  const fill = (template: string): string =>
    template
      .replace(/\{\{if (\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_all, name: string, inner: string) => (variables[name] ? inner : ''))
      .replace(/\{\{var (\w+)\}\}/g, (_all, name: string) => variables[name] ?? '');
  const lines = [wording.heading, ...wording.lines.map(fill).filter((line) => line.trim() !== '')];
  if (variables['caseUrl']) lines.push(variables['caseUrl']);
  return { language: tag, subject: fill(wording.subject), text: lines.join('\n') };
}
