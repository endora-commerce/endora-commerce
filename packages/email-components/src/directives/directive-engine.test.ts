import { describe, expect, it } from 'vitest';
import { renderDirectives, strayDirectives } from './directive-engine.js';

describe('renderDirectives', () => {
  it('substitutes nested var paths', () => {
    expect(renderDirectives('Hello {{var customer.firstName}}', { customer: { firstName: 'Anna' } })).toBe('Hello Anna');
  });

  it('resolves missing var to empty string and never throws', () => {
    expect(renderDirectives('X{{var a.b.c}}Y', {})).toBe('XY');
  });

  it('escapes var values in HTML mode but leaves raw in text mode', () => {
    const ctx = { name: '<b>&"' };
    expect(renderDirectives('{{var name}}', ctx, { escape: true })).toBe('&lt;b&gt;&amp;&quot;');
    expect(renderDirectives('{{var name}}', ctx)).toBe('<b>&"');
  });

  it('includes if block when truthy, skips when falsy', () => {
    expect(renderDirectives('{{if flag}}YES{{/if}}', { flag: true })).toBe('YES');
    expect(renderDirectives('{{if flag}}YES{{/if}}', { flag: false })).toBe('');
    expect(renderDirectives('{{if list}}has{{/if}}', { list: [] })).toBe('');
    expect(renderDirectives('{{if list}}has{{/if}}', { list: [1] })).toBe('has');
  });

  it('takes the else of an if that does not hold (issue #3670)', () => {
    const tpl = '{{if a}}A{{if b}}B{{else}}b{{/if}}{{else}}{{for i in list}}{{var i}}{{/for}}{{/if}}!';
    expect(renderDirectives(tpl, { a: true, b: true, list: ['x'] })).toBe('AB!');
    expect(renderDirectives(tpl, { a: true, list: ['x'] })).toBe('Ab!');
    expect(renderDirectives(tpl, { list: ['x', 'y'] })).toBe('xy!');
  });

  it('leaves an else outside an if as it is written', () => {
    expect(renderDirectives('{{else}} {{for i in list}}{{else}}{{/for}}', { list: [1] })).toBe('{{else}} {{else}}');
  });

  it('iterates for loops binding the alias', () => {
    const out = renderDirectives('{{for item in order.items}}[{{var item.sku}}]{{/for}}', {
      order: { items: [{ sku: 'A' }, { sku: 'B' }] },
    });
    expect(out).toBe('[A][B]');
  });

  it('handles nested if inside for', () => {
    const out = renderDirectives('{{for i in items}}{{if i.on}}{{var i.n}}{{/if}}{{/for}}', {
      items: [{ on: true, n: '1' }, { on: false, n: '2' }, { on: true, n: '3' }],
    });
    expect(out).toBe('13');
  });

  it('returns input unchanged when no directives present', () => {
    expect(renderDirectives('plain text', {})).toBe('plain text');
  });

  it('skips a for over a non-array', () => {
    expect(renderDirectives('{{for x in y}}Z{{/for}}', { y: 'nope' })).toBe('');
  });
});

describe('strayDirectives (issue #3179)', () => {
  it('names what is sent as it stands, once, and none of the directives', () => {
    expect(
      strayDirectives([
        'Hello {{subscriber.email}} and {{var subscriber.email}}',
        {
          root: { props: {} },
          content: [
            { type: 'transactional_emails.EmailText', props: { text: '{{if a}}{{ subscriber.email }}{{/if}} {{subscriber.email}}' } },
            { type: 'transactional_emails.EmailRichText', props: { html: '<p>{{name}}</p>', content: { type: 'doc', text: '{{old}}' } } },
          ],
        },
      ]),
    ).toEqual(['{{subscriber.email}}', '{{ subscriber.email }}', '{{name}}']);
    expect(strayDirectives({ content: '{{for item in items}}{{var item.name}}{{/for}} {single}' })).toEqual([]);
  });
});
