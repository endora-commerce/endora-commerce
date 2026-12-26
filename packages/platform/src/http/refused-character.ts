import type { FastifyRequest } from 'fastify';

/** How deep a request body is searched, and how many of its values. */
const MAX_DEPTH = 64;
const MAX_VALUES = 200_000;

const NUL = '\u0000';

/**
 * Whether the path, the query or the parsed body of `request` carries a NUL character, in a value or
 * in the name of a field. An uploaded file is not searched.
 *
 * Asked only once the database has refused a statement in a way such a character causes: it tells a request that sent it from a value of this server's own, which is a fault here.
 */
export function carriesNul(request: Pick<FastifyRequest, 'params' | 'query' | 'body'>): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [request.params, request.query, request.body].map((value) => ({
    value,
    depth: 0,
  }));
  for (let seen = 0; pending.length > 0 && seen < MAX_VALUES; seen += 1) {
    const { value, depth } = pending.pop()!;
    if (typeof value === 'string') {
      if (value.includes(NUL)) return true;
    } else if (typeof value === 'object' && value !== null && !ArrayBuffer.isView(value) && depth < MAX_DEPTH) {
      for (const [name, inner] of Object.entries(value)) {
        if (name.includes(NUL)) return true;
        pending.push({ value: inner, depth: depth + 1 });
      }
    }
  }
  return false;
}
