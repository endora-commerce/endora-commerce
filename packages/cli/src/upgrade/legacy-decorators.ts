/**
 * The instance's root `tsconfig.json` and the decorators of its overlay entities (issue #1943).
 *
 * `backend/test/entities.generated.ts` imports an overlay module's `backend.ts` from source, so
 * a test runner has to transform the entity classes itself. Vite takes `experimentalDecorators`
 * from the nearest `tsconfig.json` above the file, and for `apps/**` that is the root one; the
 * configuration that compiles the overlays, `backend/tsconfig.apps.json`, is a name no lookup
 * finds. Without the option every test that imports an overlay entity fails on import.
 *
 * The file is the client's, so the option is inserted and nothing else of the text moves: the
 * comments, the order and the indentation stay. An option set to `false` was chosen, and is
 * reported.
 */
import ts from 'typescript';

export const ROOT_TSCONFIG = 'tsconfig.json';
export const DECORATORS_OPTION = 'experimentalDecorators';

export type DecoratorsVerdict =
  | { readonly kind: 'set' }
  | { readonly kind: 'insert'; readonly after: string }
  | { readonly kind: 'report'; readonly remedy: string };

const ADD = `add \`"${DECORATORS_OPTION}": true\` to its \`compilerOptions\``;
const WHY = 'a test runner reads the decorators of the overlay entities under `apps/` by it';

/** What an upgrade does about `text`, the content of the root `tsconfig.json` at `file`. */
export function judgeLegacyDecorators(text: string, file: string): DecoratorsVerdict {
  const source = ts.parseJsonText(file, text);
  // The value in effect, so one a configuration this file extends sets counts as set. The
  // program's files are not asked for: the options are all that is read.
  const { options } = ts.parseJsonSourceFileConfigFileContent(
    source,
    { ...ts.sys, readDirectory: () => [] },
    ts.sys.resolvePath(`${file}/..`),
  );
  if (options.experimentalDecorators === true) return { kind: 'set' };
  if (options.experimentalDecorators === false) {
    return { kind: 'report', remedy: `it is \`false\`; set it to \`true\`, because ${WHY}` };
  }

  const root = source.statements[0]?.expression;
  const property =
    root !== undefined && ts.isObjectLiteralExpression(root)
      ? root.properties.find(
          (candidate): candidate is ts.PropertyAssignment =>
            ts.isPropertyAssignment(candidate) &&
            ts.isStringLiteral(candidate.name) &&
            candidate.name.text === 'compilerOptions',
        )
      : undefined;
  const compilerOptions = property?.initializer;
  if (
    compilerOptions === undefined ||
    !ts.isObjectLiteralExpression(compilerOptions) ||
    compilerOptions.properties.length === 0
  ) {
    return { kind: 'report', remedy: `${ADD}, because ${WHY}` };
  }
  const at = compilerOptions.getStart(source) + 1;
  const gap = /^\s*/.exec(text.slice(at))![0];
  return { kind: 'insert', after: `${text.slice(0, at)}${gap}"${DECORATORS_OPTION}": true,${text.slice(at)}` };
}
