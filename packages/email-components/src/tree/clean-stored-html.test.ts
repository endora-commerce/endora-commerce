import { describe, expect, it } from 'vitest';
import { cleanEmailBuilderContent } from './clean-stored-html.js';
import { sanitizeEmailHtml } from '../render/sanitize-email-html.js';

/**
 * What the builders store for a rich-text block (`html`) and a footer block
 * (`text`) is the cleaned form the sent e-mail renders, so a stored tree holds
 * nothing the e-mail would drop.
 */

const RICH_HTML = '<p>Hi</p><img src=x onerror="alert(1)">';
const FOOTER_TEXT = 'Acme Ltd\n<span onmouseover="go()">Street 1</span>\n<a href="{{var unsubscribeUrl}}">Unsubscribe</a>';

const rich = (html: unknown, id = 'r-1') => ({
  type: 'transactional_emails.EmailRichText',
  props: { id, html, align: 'left', content: { type: 'doc', content: [{ type: 'paragraph' }] } },
});
const footer = (text: unknown, id = 'f-1') => ({
  type: 'transactional_emails.EmailFooterLegal',
  props: { id, text, align: 'center' },
});

const props = (node: unknown): Record<string, unknown> => (node as { props: Record<string, unknown> }).props;

describe('cleanEmailBuilderContent', () => {
  it('cleans rich-text html and footer text at the top level of a tree', () => {
    const tree = { root: { props: {} }, content: [rich(RICH_HTML), footer(FOOTER_TEXT)], zones: {} };
    const out = cleanEmailBuilderContent(tree);
    expect(props(out.content[0])['html']).toBe('<p>Hi</p>');
    expect(props(out.content[1])['text']).toBe(
      'Acme Ltd\n<span>Street 1</span>\n<a href="{{var unsubscribeUrl}}" target="_blank" rel="noreferrer">Unsubscribe</a>',
    );
  });

  it('keeps the footer text as authored — line breaks stay line breaks', () => {
    const out = cleanEmailBuilderContent({ content: [footer('Line one\nLine two')] });
    expect(props(out.content[0])['text']).toBe('Line one\nLine two');
  });

  it('reaches blocks nested in zones, slots and section children', () => {
    const tree = {
      root: { props: {} },
      content: [
        {
          type: 'transactional_emails.EmailSection',
          props: { id: 's-1', children: [rich(RICH_HTML, 'r-2')] },
        },
      ],
      zones: { 'c-1:column': [footer('<b onclick="x()">B</b>', 'f-2')] },
    };
    const out = cleanEmailBuilderContent(tree);
    const children = props(out.content[0])['children'] as unknown[];
    expect(props(children[0])['html']).toBe('<p>Hi</p>');
    expect(props(out.zones['c-1:column']![0])['text']).toBe('<b>B</b>');
  });

  it('cleans every tree of a language envelope and every step of an automation', () => {
    const envelope = { schema_version: 1, languages: { 'en-US': { content: [rich(RICH_HTML)] } } };
    expect(props(cleanEmailBuilderContent(envelope).languages['en-US'].content[0])['html']).toBe('<p>Hi</p>');
    const steps = [
      { type: 'wait', days: 2 },
      { type: 'send', subject: 'Hello', content: { root: { props: {} }, content: [rich(RICH_HTML)] } },
    ];
    const cleaned = cleanEmailBuilderContent(steps);
    expect(cleaned[0]).toEqual({ type: 'wait', days: 2 });
    const send = cleaned[1] as { content: { content: unknown[] } };
    expect(props(send.content.content[0])['html']).toBe('<p>Hi</p>');
  });

  it('leaves the rich-text editor document, other blocks and non-string values as they are', () => {
    const tree = {
      content: [
        rich(RICH_HTML),
        { type: 'transactional_emails.EmailText', props: { id: 't-1', text: '<b>kept as typed</b>' } },
        rich(undefined, 'r-3'),
      ],
    };
    const out = cleanEmailBuilderContent(tree);
    expect(props(out.content[0])['content']).toEqual(props(tree.content[0])['content']);
    expect(props(out.content[1])['text']).toBe('<b>kept as typed</b>');
    expect(props(out.content[2])['html']).toBeUndefined();
  });

  it('does not change the value it was given, and is stable when run again', () => {
    const tree = { content: [rich(RICH_HTML), footer(FOOTER_TEXT)] };
    const once = cleanEmailBuilderContent(tree);
    expect(props(tree.content[0])['html']).toBe(RICH_HTML);
    expect(cleanEmailBuilderContent(once)).toEqual(once);
  });

  it('stores what the sent e-mail renders for rich text', () => {
    const out = cleanEmailBuilderContent({ content: [rich(RICH_HTML)] });
    expect(props(out.content[0])['html']).toBe(sanitizeEmailHtml(RICH_HTML));
  });
});
