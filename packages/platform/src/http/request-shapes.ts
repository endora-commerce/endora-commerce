import type { RouteOptions } from 'fastify';
import type { OpenAPIV3_1 } from 'openapi-types';
import { z } from 'zod';

/**
 * What a route accepts, for the API description (issue #3432). The shapes are the Zod schemas the
 * route validates with, never a second description written by hand.
 */
export interface RouteRequestShapes {
  readonly body?: z.ZodType;
  readonly query?: z.ZodType;
  readonly params?: z.ZodType;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The schemas a handler parses the request with **itself**, named so that the API description
     * can publish them. Nothing is validated with them here: when and how a request is refused stays
     * the handler's. Name the same constant the handler parses — `check:route-requests` holds that
     * for the modules of this repository. A route that takes nothing beyond its path may say `{}`.
     */
    request?: RouteRequestShapes;
  }
}

/** On an operation: it may accept more than it lists, because the route names no shape. */
export const REQUEST_DESCRIBED = 'x-request-described';

export interface RequestDescription {
  readonly parameters?: OpenAPIV3_1.ParameterObject[];
  readonly requestBody?: OpenAPIV3_1.RequestBodyObject;
  readonly [REQUEST_DESCRIBED]?: false;
}

type JsonSchema = OpenAPIV3_1.SchemaObject & { readonly properties?: Record<string, OpenAPIV3_1.SchemaObject> };
type Part = keyof RouteRequestShapes;

const FASTIFY_PART = { body: 'body', query: 'querystring', params: 'params' } as const;
/** What a handler may read of the request without taking input the description should name. */
const NOT_INPUT = /^(params|id|headers|log|ip|ips|method|url|originalUrl|hostname|host|protocol|actor|cookies|routeOptions|server|signal)$/;

/** The schema a route names for one part of the request: the one Fastify validates with comes first. */
function schemaOf(route: RouteOptions, part: Part): unknown {
  return (
    (route.schema as Record<string, unknown> | undefined)?.[FASTIFY_PART[part]] ?? route.config?.request?.[part]
  );
}

/**
 * The parameters and the body one route accepts. `report` is told about a schema that cannot be
 * published; the route then stays listed, and is marked rather than shown as taking nothing.
 */
export function describeRequest(
  route: RouteOptions,
  components: Record<string, OpenAPIV3_1.SchemaObject>,
  componentName: string,
  report: (part: Part, reason: unknown) => void,
): RequestDescription {
  let described = isDeclared(route) ? !readsUnnamed(route) : takesNothing(route.handler);
  const published = (part: Part): JsonSchema | null => {
    const schema = schemaOf(route, part);
    if (schema === undefined) return null;
    try {
      const json = jsonSchemaOf(schema, components, `${componentName}_${part}`);
      if (part !== 'body' && json.properties === undefined) throw new Error('it is not an object of named parameters');
      return json;
    } catch (reason) {
      report(part, reason);
      described = false;
      return null;
    }
  };

  const path = published('params');
  const query = published('query');
  const body = published('body');
  const parameters: OpenAPIV3_1.ParameterObject[] = [
    ...pathNames(route.url).map((name) => parameter('path', name, path?.properties?.[name] ?? { type: 'string' }, true)),
    ...Object.entries(query?.properties ?? {}).map(([name, schema]) =>
      parameter('query', name, schema, query?.required?.includes(name) ?? false),
    ),
  ];
  return {
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(body !== null
      ? {
          requestBody: {
            required: !acceptsUndefined(schemaOf(route, 'body')),
            content: { 'application/json': { schema: body } },
          },
        }
      : {}),
    ...(described ? {} : { [REQUEST_DESCRIBED]: false as const }),
  };
}

function isDeclared(route: RouteOptions): boolean {
  return (
    route.config?.request !== undefined || schemaOf(route, 'body') !== undefined || schemaOf(route, 'query') !== undefined
  );
}

/** Whether the handler of a route that names some of its shapes is seen to read a part it does not name. */
function readsUnnamed(route: RouteOptions): boolean {
  const uses = usesOfRequest(route.handler) ?? [];
  return (['body', 'query'] as const).some((part) => schemaOf(route, part) === undefined && uses.includes(part));
}

/**
 * Whether a handler that names no shape can be seen to take nothing but its path. Read from its own
 * source, and only a plain case counts: a handler that hands the whole request on, or whose source
 * says nothing, is not shown as taking nothing.
 */
function takesNothing(handler: RouteOptions['handler'] | undefined): boolean {
  if (handler === undefined) return false;
  const source = Function.prototype.toString.call(handler);
  if (handler.length === 0) {
    return !/\barguments\b|\[native code\]/.test(source) && /^(async\s*)?(function\s*\w*\s*)?\(\s*\)/.test(source);
  }
  return usesOfRequest(handler)?.every((property) => property !== undefined && NOT_INPUT.test(property)) ?? false;
}

/**
 * Each use a handler makes of its request, by property: `undefined` for the request itself, handed on
 * whole. `null` when its source does not say.
 */
function usesOfRequest(handler: RouteOptions['handler'] | undefined): readonly (string | undefined)[] | null {
  if (handler === undefined) return null;
  const source = Function.prototype.toString.call(handler);
  if (source.includes('[native code]')) return null;
  const request = /^(?:async\s+)?(?:function\s*\w*\s*)?(?:\(\s*)?([A-Za-z_$][\w$]*)/.exec(source)?.[1];
  if (request === undefined || request === 'async' || request === 'function') return null;
  const name = request.replace(/\$/g, '\\$&');
  return [...source.matchAll(new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.)${name}(?![\\w$])(?:\\??\\.([\\w$]+))?`, 'g'))]
    .slice(1)
    .map(([, property]) => property);
}

/** The names in a Fastify address, as its OpenAPI spelling lists them. */
function pathNames(url: string): string[] {
  return [...url.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);
}

function parameter(
  where: 'path' | 'query',
  name: string,
  schema: OpenAPIV3_1.SchemaObject,
  required: boolean,
): OpenAPIV3_1.ParameterObject {
  const { description, ...rest } = schema;
  return { name, in: where, required, ...(description === undefined ? {} : { description }), schema: rest as OpenAPIV3_1.ParameterObject['schema'] & object };
}

function acceptsUndefined(schema: unknown): boolean {
  return (schema as z.ZodType)._zod.optin === 'optional';
}

/**
 * A Zod schema as the client meets it, before the transforms (`io: 'input'`).
 *
 * **No default and no example is published.** Zod writes the value of a default out, and one that is a
 * function is called for it, so a default read from the environment or from a setting would stand in
 * the document; the two cannot be told apart from here. A property with a default is optional.
 */
function jsonSchemaOf(
  schema: unknown,
  components: Record<string, OpenAPIV3_1.SchemaObject>,
  componentName: string,
): JsonSchema {
  if (!(schema instanceof z.ZodType)) throw new Error('it is not a Zod schema');
  const { $schema: _dialect, $defs, ...json } = z.toJSONSchema(schema, {
    io: 'input',
    override: ({ jsonSchema }) => {
      delete jsonSchema.default;
      delete jsonSchema.examples;
    },
  });
  const text = JSON.stringify(json);
  if ($defs === undefined && !text.includes('"$ref":"#"')) return JSON.parse(text) as JsonSchema;
  // A schema that refers to itself points into its own document; this one has a place for each part.
  const moved = (part: unknown): JsonSchema =>
    JSON.parse(
      JSON.stringify(part)
        .replaceAll('"$ref":"#"', `"$ref":"#/components/schemas/${componentName}"`)
        .replaceAll('"$ref":"#/$defs/', `"$ref":"#/components/schemas/${componentName}_`),
    ) as JsonSchema;
  for (const [name, part] of Object.entries($defs ?? {})) components[`${componentName}_${name}`] = moved(part);
  const root = moved(json);
  if (text.includes('"$ref":"#"')) components[componentName] = root;
  return root;
}
