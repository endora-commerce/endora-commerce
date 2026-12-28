/**
 * The `onLoadNormalized` of an editor that compares its draft with the saved version (issue #2961):
 * there is nothing to keep. The canvas holds the completed document, and the first edit reports it
 * whole. One function, because the canvas keys its change handler on the identity.
 */
export function ignoreLoadCompletion(): void {}
