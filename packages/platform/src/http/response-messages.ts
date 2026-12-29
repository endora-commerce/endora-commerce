import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * `request.responseMessage(ref)` — a sentence of a module's bundle for a
 * **successful** answer (issue #2143), in the language the response is answered in.
 *
 * A refusal is translated by the error envelope. A `200` that reports some of its
 * lines as not done has no error to translate, so each entry carries its machine
 * reason and, beside it, the optional `message` this answers. The lookup is the
 * envelope's own: the same language, the same translator, and for `{ code }` the
 * same bundle a refusal with that code is worded from.
 *
 * **`null` when there is no true sentence**: the bundle has no such key, the code
 * belongs to no module, a placeholder was left unfilled, or the lookup failed. The
 * caller then sends no `message` — never a key — and the client words the reason
 * itself. It never throws: the lines it describes are already written.
 *
 * Exports nothing a module names, as `response-language.ts`.
 */
export type ResponseMessageRef =
  | {
      /** The module whose bundle holds the sentence. */
      readonly moduleId: string;
      /** The key inside that bundle, without the module id. */
      readonly key: string;
      readonly params?: Readonly<Record<string, string | number>>;
    }
  /** The sentence of a refusal code (`errors.<CODE>`), in its owner's bundle. */
  | { readonly code: string };

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * A bundle sentence for a line of a successful answer, or `null` when there is
     * none. Decorated by `registerErrorEnvelope`, which every composition installs.
     */
    responseMessage(ref: ResponseMessageRef): Promise<string | null>;
  }
}

export function installResponseMessages(
  app: FastifyInstance,
  read: (request: FastifyRequest, ref: ResponseMessageRef) => Promise<string | null>,
): void {
  if (app.hasRequestDecorator('responseMessage')) return;
  app.decorateRequest('responseMessage', function responseMessage(this: FastifyRequest, ref: ResponseMessageRef) {
    return read(this, ref).catch((error: unknown) => {
      this.log.warn({ err: error }, 'a message of the response could not be translated; the answer carries none');
      return null;
    });
  });
}
