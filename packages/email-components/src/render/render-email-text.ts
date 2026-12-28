// Pure plain-text email renderer (feature 047 + email builder expansion).

import {
  DEFAULT_LOGO_ALT,
  footerTextFor,
  logoAlt,
  type EmailLayoutTexts,
} from '../defaults/layout-texts.js';
import type { PuckDataTree } from '../schema/envelope.js';
import type { EmailSocialProps } from '../schema/component-types.js';
import { EMAIL_ORDER_LABELED_FIELDS } from '../schema/component-types.js';
import {
  renderContributedBlock,
  type EmailBlockRenderingOptions,
} from './block-renderers.js';
import { footerLegalPlainText, guardLoneVariableHref, orderLinesLoop, renderEmailHtml } from './render-email-html.js';
import type { EmailOrderLabelOverrides } from './order-labels.js';
import { emailHtmlToPlainText, linksAsWords, sanitizeEmailHtml } from './sanitize-email-html.js';

export interface RenderEmailTextEmbeds {
  blocks: Record<string, PuckDataTree>;
  templates: Record<string, PuckDataTree>;
}

export interface RenderEmailTextOptions extends EmailBlockRenderingOptions {
  embeds?: RenderEmailTextEmbeds;
  maxDepth?: number;
  /** Handed to contributed renderers; first-party text has no localised string. */
  language?: string;
  /** Handed to contributed renderers whose text is derived from their HTML. */
  accentColor?: string;
  /** Handed to the HTML a contributed block's slots are drawn with (issue #2457). */
  orderLabels?: EmailOrderLabelOverrides;
  /** The shared layout's texts the caller resolved (issue #3076). */
  layoutTexts?: EmailLayoutTexts;
}

interface PuckNode {
  type: string;
  props?: Record<string, unknown>;
}

interface Ctx {
  embeds: RenderEmailTextEmbeds;
  depth: number;
  maxDepth: number;
  tree: PuckDataTree;
  language: string;
  accent: string;
  orderLabels: EmailOrderLabelOverrides;
  layoutTexts: EmailLayoutTexts;
  contributed: EmailBlockRenderingOptions;
}

function asNodes(list: unknown[] | null | undefined): PuckNode[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (raw): raw is PuckNode =>
      !!raw && typeof raw === 'object' && typeof (raw as PuckNode).type === 'string',
  );
}

function treeContent(tree: PuckDataTree | null | undefined): PuckNode[] {
  return asNodes(tree?.content);
}

function str(props: Record<string, unknown> | undefined, key: string, fallback = ''): string {
  const v = props?.[key];
  return typeof v === 'string' ? v : fallback;
}

function slotChildren(node: PuckNode, ctx: Ctx, slotName = 'content'): PuckNode[] {
  const id = node.props?.['id'];
  if (typeof id === 'string' && ctx.tree.zones) {
    const zone = ctx.tree.zones[`${id}:${slotName}`];
    if (Array.isArray(zone) && zone.length > 0) return asNodes(zone);
  }
  const inline = node.props?.[slotName];
  if (Array.isArray(inline)) return asNodes(inline);
  return [];
}

function renderNode(node: PuckNode, ctx: Ctx): string {
  const p = node.props ?? {};
  switch (node.type) {
    case 'transactional_emails.EmailHeading':
    case 'transactional_emails.EmailText':
    case 'transactional_emails.EmailCallout':
      return `${str(p, 'text')}\n`;
    case 'transactional_emails.EmailFooterLegal':
      return `${footerLegalPlainText(footerTextFor(str(p, 'text'), ctx.language, ctx.layoutTexts))}\n`;
    case 'transactional_emails.EmailRichText':
      return `${emailHtmlToPlainText(linksAsWords(sanitizeEmailHtml(str(p, 'html'))))}\n`;
    case 'transactional_emails.EmailButton': {
      const href = str(p, 'href');
      return guardLoneVariableHref(href, `${str(p, 'label', 'Button')}${href ? `: ${href}` : ''}\n`);
    }
    case 'transactional_emails.EmailLogo': {
      const alt = str(p, 'alt');
      if (alt !== DEFAULT_LOGO_ALT) return alt ? `[${alt}]\n` : '';
      const name = logoAlt(alt, ctx.layoutTexts);
      return name ? `${name}\n` : '';
    }
    case 'transactional_emails.EmailImage': {
      const alt = str(p, 'alt');
      return alt ? `[${alt}]\n` : '';
    }
    case 'transactional_emails.EmailDivider':
      return `----------------------------------------\n`;
    case 'transactional_emails.EmailSpacer':
      return `\n`;
    case 'transactional_emails.EmailTable': {
      const headers = Array.isArray(p['columns'])
        ? (p['columns'] as Array<{ label?: string }>).map((c) => c?.label ?? '').join('\t')
        : '';
      const rows = Array.isArray(p['tableRows'])
        ? (p['tableRows'] as Array<{ cells?: Array<{ value?: string }> }>)
            .map((row) => (row.cells ?? []).map((c) => c?.value ?? '').join('\t'))
            .join('\n')
        : '';
      return `${[headers, rows].filter(Boolean).join('\n')}\n`;
    }
    case 'transactional_emails.EmailSection':
      return slotChildren(node, ctx)
        .map((n) => renderNode(n, ctx))
        .join('');
    case 'transactional_emails.EmailRow': {
      const cols = slotChildren(node, ctx, 'content').filter((n) => n.type === 'transactional_emails.EmailColumn');
      return (
        cols
          .map((col) =>
            slotChildren(col, ctx, 'content')
              .map((n) => renderNode(n, ctx))
              .join(''),
          )
          .filter(Boolean)
          .join('\n') + (cols.length ? '\n' : '')
      );
    }
    case 'transactional_emails.EmailColumn':
      return slotChildren(node, ctx, 'content')
        .map((n) => renderNode(n, ctx))
        .join('');
    case 'catalog.EmailProductCard':
      return [str(p, 'title'), str(p, 'sku'), str(p, 'price'), str(p, 'href')].filter(Boolean).join(' — ') + '\n';
    case 'catalog.EmailProductGrid': {
      const items = Array.isArray(p['items'])
        ? (p['items'] as Array<{ title?: string; sku?: string; price?: string; href?: string }>)
        : [];
      return (
        items
          .map((item) => [item?.title, item?.sku, item?.price, item?.href].filter(Boolean).join(' — '))
          .filter(Boolean)
          .join('\n') + (items.length ? '\n' : '')
      );
    }
    case 'catalog.EmailCategoryGrid': {
      const items = Array.isArray(p['items'])
        ? (p['items'] as Array<{ title?: string; href?: string }>)
        : [];
      return (
        items
          .map((item) => [item?.title, item?.href].filter(Boolean).join(' — '))
          .filter(Boolean)
          .join('\n') + (items.length ? '\n' : '')
      );
    }
    case 'orders.EmailOrderSummary': {
      if (typeof p['body'] === 'string' && !('showName' in p)) {
        return `${str(p, 'title', 'Order summary')}\n${str(p, 'body')}\n`;
      }
      const lines = [str(p, 'title', 'Order summary')];
      const parts: string[] = [];
      if (p['showSku'] === true) parts.push('{{var item.sku}}');
      if (p['showName'] !== false) parts.push('{{var item.name}}');
      if (p['showQuantity'] !== false) parts.push('× {{var item.quantity}}');
      if (p['showPrice'] !== false) parts.push('{{var item.price}}');
      const more =
        '{{if order.moreItemsText}}\n{{var order.moreItemsText}}' +
        '{{if order.moreItemsUrl}} {{var order.moreItemsLinkText}}: {{var order.moreItemsUrl}}{{/if}}\n{{/if}}';
      lines.push(orderLinesLoop(`\n${parts.join(' ')}\n`) + more);
      if (p['showTotals'] === true) lines.push('{{var order.summaryText}}');
      return `${lines.join('\n')}\n`;
    }
    case 'orders.EmailOrderId':
    case 'orders.EmailBillingAddress':
    case 'orders.EmailShippingAddress':
    case 'orders.EmailOrderTotals':
    case 'orders.EmailAppliedDiscounts':
    case 'orders.EmailDeliveryMethod':
    case 'orders.EmailPaymentMethod': {
      const meta = EMAIL_ORDER_LABELED_FIELDS[node.type];
      const title = str(p, 'title', meta.defaultTitle);
      return `${title ? `${title}\n` : ''}{{var ${meta.varKey}}}\n`;
    }
    case 'transactional_emails.EmailSocial': {
      const links = Array.isArray(p['links']) ? (p['links'] as EmailSocialProps['links']) : [];
      return `${links.map((l) => l?.href ?? '').filter(Boolean).join(' ')}\n`;
    }
    case 'transactional_emails.EmailInsertBlock':
      return renderEmbed('blocks', str(p, 'code'), ctx);
    case 'transactional_emails.EmailInsertTemplate':
      return renderEmbed('templates', str(p, 'code'), ctx);
    default:
      // Only here: a name a `case` above answers never reaches a contribution.
      return renderContributedBlock(node.type, p, ctx.contributed, (renderer, props) => {
        const slotNodes = (nodes: unknown): unknown[] => (Array.isArray(nodes) ? nodes : []);
        if (renderer.text !== undefined) {
          return renderer.text(props, {
            language: ctx.language,
            accentColor: ctx.accent,
            renderSlot: (nodes) =>
              asNodes(slotNodes(nodes))
                .map((n) => renderNode(n, ctx))
                .join(''),
          });
        }
        // No text function: derive it from the block's own HTML, with its slots
        // drawn by the HTML host. A row boundary is the one line break the
        // table layout has, so it becomes one before the tags are stripped.
        const html = renderer.html(props, {
          language: ctx.language,
          accentColor: ctx.accent,
          renderSlot: (nodes) =>
            renderEmailHtml(
              { root: { props: {} }, content: slotNodes(nodes), zones: ctx.tree.zones ?? {} },
              {
                document: false,
                embeds: ctx.embeds,
                maxDepth: ctx.maxDepth,
                language: ctx.language,
                accentColor: ctx.accent,
                orderLabels: ctx.orderLabels,
                layoutTexts: ctx.layoutTexts,
                ...ctx.contributed,
              },
            ),
        });
        const text = emailHtmlToPlainText(html.replace(/<\/tr>/gi, '<br />'));
        return text === '' ? '' : `${text}\n`;
      });
  }
}

function renderEmbed(kind: 'blocks' | 'templates', code: string, ctx: Ctx): string {
  if (!code || ctx.depth >= ctx.maxDepth) return '';
  const tree = ctx.embeds[kind][code];
  if (!tree) return '';
  return treeContent(tree)
    .map((n) => renderNode(n, { ...ctx, tree, depth: ctx.depth + 1 }))
    .join('');
}

export function renderEmailText(
  tree: PuckDataTree | null | undefined,
  opts: RenderEmailTextOptions = {},
): string {
  const safeTree: PuckDataTree = tree ?? { root: { props: {} }, content: [], zones: {} };
  const ctx: Ctx = {
    embeds: opts.embeds ?? { blocks: {}, templates: {} },
    depth: 0,
    maxDepth: opts.maxDepth ?? 3,
    tree: safeTree,
    language: opts.language ?? 'en-US',
    accent: opts.accentColor ?? '#1f2937',
    orderLabels: opts.orderLabels ?? {},
    layoutTexts: opts.layoutTexts ?? {},
    contributed: {
      ...(opts.blockRenderers ? { blockRenderers: opts.blockRenderers } : {}),
      ...(opts.onBlockError ? { onBlockError: opts.onBlockError } : {}),
    },
  };
  return treeContent(safeTree)
    .map((n) => renderNode(n, ctx))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
