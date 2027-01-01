/**
 * A text set on the Translations screen goes into a template before the directives are run over it,
 * so an unclosed `{{if}}` in it would take everything after it along. Only a whole `{{var …}}` keeps
 * its meaning; any other directive is printed.
 */
export function withVariablesOnly(text: string): string {
  return text.replace(/\{(?=\{)(?!\{\s*var\b[^{}]*\}\})/g, '{ ');
}
