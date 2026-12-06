import type { HideOn, ResponsiveProp } from './responsive.js';
import type { PageBuilderEditorProps } from './editor-chrome.js';

export type HideOnProps = PageBuilderEditorProps & {
  hideOn?: HideOn;
  /**
   * The block's place per breakpoint in a flex or grid parent
   * (`specs/163-page-builder-marketing-pages/` T156), one of
   * `STACK_ORDER_VALUES`; read by `withHideOn`, which owns its values.
   */
  stackOrder?: string | ResponsiveProp<string>;
  /**
   * The block's custom CSS (`specs/195-page-builder-styling-gaps/` FR-001): the
   * body of a style rule on the block's outer box, rendered by `withHideOn`
   * inside an `@scope` keyed by its hash (`scopeBlockCss`).
   */
  customCss?: string;
};
