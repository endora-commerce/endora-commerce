import type { Data } from '@puckeditor/core';

/**
 * Stored pages whose blocks are nested through every kind of slot the page builder has (issue
 * #2327): a group of sections, a section, rows in columns in rows, the slides of a content slider and
 * the panel of a tab, which is a slot inside an array field. They are written the way a saved page is
 * stored: every block has its id, and the settings that a block completes by itself on opening (a
 * heading's size and font, a row's layout, a slider's controls) are there, because a saved page has them.
 */

type Block = Data['content'][number];

const block = (type: string, id: string, props: Record<string, unknown> = {}): Block => ({ type, props: { id, ...props } });

const richDoc = (text: string): Record<string, unknown> => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const heading = (id: string, text: string): Block => block('cms.Heading', id, { level: 'h2', size: 'h2', font: 'custom', text: richDoc(text) });
const text = (id: string, copy: string): Block => block('cms.Text', id, { text: copy, fontSize: { base: 14, desktop: 18 } });
const row = (id: string, content: Block[], props: Record<string, unknown> = {}): Block =>
  block('cms.Row', id, { sectionLayout: 'in_flow', ...props, content });
const column = (id: string, span: unknown, content: Block[]): Block => block('cms.Column', id, { span, content });

/** A group of two sections, a row inside a column of a row, and a block on the page itself. */
const sections: Data = {
  root: { props: {} },
  content: [
    block('cms.SectionGroup', 'group-1', {
      content: [
        block('cms.Section', 'section-1', {
          anchor: 'offer',
          content: [
            heading('heading-1', 'Our offer'),
            row(
              'row-1',
              [
                column('column-1', { base: 12, desktop: 8 }, [
                  text('text-1', 'Text in a column'),
                  row('row-2', [
                    column('column-3', 6, [text('text-2', 'Text in a row in a column')]),
                    column('column-4', 6, []),
                  ]),
                ]),
                column('column-2', { base: 12, desktop: 4 }, [
                  block('cms.Button', 'button-1', {
                    button: { label: 'Write to us', link: { kind: 'url', href: '/contact' }, style: 'primary', fill: 'solid', size: 'medium' },
                  }),
                ]),
              ],
              { gap: 16 },
            ),
          ],
        }),
        block('cms.Section', 'section-2', { content: [] }),
      ],
    }),
    text('text-3', 'Text on the page itself'),
  ],
  zones: {},
};

/** A slider of slides, and tabs whose panels hold blocks, one of them a row. */
const slidesAndTabs: Data = {
  root: { props: {} },
  content: [
    block('cms.ContentSlider', 'slider-1', {
      effect: 'slide',
      bleed: 'none',
      controls: { arrows: true, dots: true },
      controlsPlacement: 'overlay',
      slides: [
        block('cms.Slide', 'slide-1', { content: [heading('heading-2', 'First slide')] }),
        block('cms.Slide', 'slide-2', {
          content: [row('row-3', [column('column-5', 12, [text('text-4', 'Text in a slide')])])],
        }),
      ],
    }),
    block('cms.Tabs', 'tabs-1', {
      items: [
        { label: 'Delivery', panel: [text('text-5', 'Text in a tab')] },
        {
          label: 'Returns',
          panel: [row('row-4', [column('column-6', 12, [heading('heading-3', 'A heading in a tab')])])],
        },
      ],
    }),
  ],
  zones: {},
};

export const NESTED_PAGES: Readonly<Record<string, Data>> = { sections, slidesAndTabs };
