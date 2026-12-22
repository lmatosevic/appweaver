import {
  OpenApiComponents,
  OpenApiHeader,
  OpenApiMediaType,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiRequestBody,
  OpenApiResponse,
  Referenced
} from '../../types';
import {
  annotationDocs,
  componentReference,
  isComponentReference,
  SchemaConverter
} from './schema-converter';
import {
  inline,
  intersection,
  NEVER,
  object,
  printDocs,
  printType,
  reference,
  STRING,
  text,
  TypeMember,
  TypeNode,
  UNKNOWN
} from './type-node';
import { TypeRegistry } from './type-registry';

/** The methods of a path item, in the order they are declared. */
const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace'
] as const;

/** The kinds of parameters, in the order they are declared. */
const PARAMETER_KINDS = ['query', 'header', 'path', 'cookie'];

/** The status of an error response, whose references are declared once per set the operations share. */
const ERROR_STATUS = /^(?:[45]\d\d|[45]XX|default)$/;

/** The name of the types holding a set of error responses the operations share, followed by its number. */
const ERROR_RESPONSES = 'ErrorResponses';

/** The helpers a response of one media type is written with. */
const HELPERS = {
  JsonResponse: {
    docs: 'A response with a JSON body.',
    parameters: '<T>',
    content: () => `content: { "application/json": T }`
  },
  EmptyResponse: {
    docs: 'A response without a body.',
    parameters: '',
    content: () => 'content?: never'
  },
  ContentResponse: {
    docs: 'A response with a body of another media type, i.e. a file or an event stream.',
    parameters: '<Media extends string, T>',
    content: () => 'content: { [K in Media]: T }'
  },
  ProblemResponse: {
    docs: 'An error response, its problem details narrowed to the error codes of the route.',
    parameters: '<Code extends string>',
    content: (problem: string) =>
      `content: { "application/problem+json": ${problem} & { code: Code } }`
  }
};

/**
 * Converts the paths and the components of a document to the types `openapi-fetch` reads, in a compact form:
 *
 * - a path or an operation lists only what it has, without the `query?: never` and `put?: never` of the rest
 * - a response of one media type is written with a helper: `JsonResponse<MovieSingle>`,
 *   `ProblemResponse<'RESOURCE_NOT_FOUND'>`, `ContentResponse<'text/csv', string>` or `EmptyResponse`
 * - the error responses the operations share are declared once (`ErrorResponses1`, ...), the responses of an operation
 *   becoming `{ 200: JsonResponse<MovieSingle> } & ErrorResponses1`
 */
export class RouteConverter {
  /** The types of the operations with an ID, by their ID. */
  readonly operations: TypeMember[] = [];

  /** The names the used helpers are declared under. */
  private readonly helpers = new Map<keyof typeof HELPERS, string>();
  /** The type of the problem details of the error responses, the first one met. */
  private problemType?: string;
  /** The sets of error responses, with the number of operations answering each one. */
  private readonly errorSets = new Map<
    string,
    { count: number; name?: string; members: TypeMember[] }
  >();
  private errorsName?: string;
  private declaredSets = 0;

  /**
   * Counts the error responses of every operation, so only the sets two operations share are declared.
   *
   * @param {SchemaConverter} schemas - The converter of the schemas of the document.
   * @param {TypeRegistry} registry - The names of the generated types.
   * @param {(Referenced<OpenApiPathItem>)[]} items - The path items of the document.
   */
  constructor(
    private readonly schemas: SchemaConverter,
    private readonly registry: TypeRegistry,
    items: Referenced<OpenApiPathItem>[]
  ) {
    for (const item of items) {
      const operations = schemas.resolve(item);
      for (const method of HTTP_METHODS) {
        const members = errorMembers(operations[method]?.responses ?? {});
        if (members.length) {
          const key = setKey(members);
          const set = this.errorSets.get(key) ?? { count: 0, members };
          set.count++;
          this.errorSets.set(key, set);
        }
      }
    }
  }

  /**
   * Converts the path items of the document.
   *
   * @param {string} root - The part of the document holding them, `paths` or `webhooks`.
   * @param {Record<string, Referenced<OpenApiPathItem>>} items - The path items by their path.
   * @return {TypeNode} The type of the operations by their path and method.
   */
  convertPaths(
    root: string,
    items: Record<string, Referenced<OpenApiPathItem>>
  ): TypeNode {
    return object(
      Object.entries(items).map(([path, item]) => ({
        name: path,
        type: this.schemas.convertPart(item, (resolved) =>
          this.convertPathItem(resolved, `${root}/${path}`)
        )
      }))
    );
  }

  /**
   * Converts the components of the document.
   *
   * @param {OpenApiComponents} components - The components.
   * @param {TypeNode} schemas - The type of the schemas of the components, by their key.
   * @return {TypeNode} The type of the components by their kind and key.
   */
  convertComponents(
    components: OpenApiComponents,
    schemas: TypeNode
  ): TypeNode {
    const convert = <T extends object>(
      kind: keyof OpenApiComponents,
      parts: Record<string, Referenced<T>> | undefined,
      type: (part: T, path: string) => TypeNode
    ): TypeMember => {
      const members = Object.entries(parts ?? {}).map(([name, part]) => ({
        name,
        type: this.schemas.convertPart(part, (resolved) =>
          type(resolved, `components/${kind}/${name}`)
        ),
        docs: annotationDocs(part)
      }));
      return { name: kind, type: members.length ? object(members) : NEVER };
    };

    return object([
      { name: 'schemas', type: schemas },
      convert('responses', components.responses, (response, path) =>
        this.convertResponse(response, path)
      ),
      convert('parameters', components.parameters, (parameter, path) =>
        this.convertParameter(parameter, path)
      ),
      convert('requestBodies', components.requestBodies, (body, path) =>
        this.convertRequestBody(body, path)
      ),
      convert('headers', components.headers, (header, path) =>
        this.convertHeader(header, path)
      ),
      convert('pathItems', components.pathItems, (item, path) =>
        this.convertPathItem(item, path)
      )
    ]);
  }

  /**
   * Declares the helpers and the shared error responses the converted types refer to.
   *
   * @param {boolean} comments - Whether the declarations are documented.
   * @return {string[]} The declarations.
   */
  declarations(comments: boolean): string[] {
    const helpers = [...this.helpers].map(([helper, name]) => {
      const { docs, parameters, content } = HELPERS[helper];
      return `${comments ? printDocs([docs]) : ''}export type ${name}${parameters} = { headers: { [name: string]: unknown }; ${content(this.problemType ?? '')} };`;
    });
    const errors = [...this.errorSets.values()]
      .filter(({ name }) => name)
      .map(
        ({ name, members }) =>
          `export type ${name} = ${printType(object(members), { comments: false })};`
      );
    return [...helpers, ...errors];
  }

  private convertPathItem(item: OpenApiPathItem, path: string): TypeNode {
    const members = this.convertParameters(item.parameters ?? [], path);

    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (operation) {
        members.push({
          name: method,
          type: this.convertOperation(operation, item, `${path}/${method}`),
          docs: annotationDocs(operation)
        });
      }
    }
    return object(members);
  }

  private convertOperation(
    operation: OpenApiOperation,
    item: OpenApiPathItem,
    path: string
  ): TypeNode {
    // A parameter of the operation overrides the one of the path of the same name
    const parameters = new Map(
      [...(item.parameters ?? []), ...(operation.parameters ?? [])].map(
        (parameter) => {
          const { in: kind, name } = this.schemas.resolve(parameter);
          return [`${kind}/${name}`, parameter];
        }
      )
    );
    const members = this.convertParameters([...parameters.values()], path);

    const { requestBody, operationId } = operation;
    if (requestBody) {
      members.push({
        name: 'requestBody',
        type: this.schemas.convertPart(requestBody, (body) =>
          inline(this.convertRequestBody(body, `${path}/requestBody`))
        ),
        optional: !this.schemas.resolve(requestBody).required,
        docs: annotationDocs(requestBody)
      });
    }
    members.push({
      name: 'responses',
      type: this.convertResponses(
        operation.responses ?? {},
        `${path}/responses`
      )
    });

    const type = object(members);
    if (
      !operationId ||
      this.operations.some(({ name }) => name === operationId)
    ) {
      return type;
    }
    this.operations.push({ name: operationId, type });
    return reference(`operations[${JSON.stringify(operationId)}]`);
  }

  /** The `parameters` member of a path or an operation, none without parameters. */
  private convertParameters(
    parameters: Referenced<OpenApiParameter>[],
    path: string
  ): TypeMember[] {
    const kinds = PARAMETER_KINDS.map((kind): TypeMember => {
      const members = parameters.flatMap((parameter): TypeMember[] => {
        const resolved = this.schemas.resolve(parameter);
        return resolved.in === kind
          ? [
              {
                name: resolved.name,
                type: this.schemas.convertPart(parameter, (part) =>
                  this.convertParameter(
                    part,
                    `${path}/parameters/${kind}/${part.name}`
                  )
                ),
                optional: kind !== 'path' && !resolved.required,
                docs: annotationDocs(resolved)
              }
            ]
          : [];
      });
      return {
        name: kind,
        type: object(members),
        optional: members.every(({ optional }) => optional)
      };
    }).filter(({ type }) => type.kind === 'object' && type.members.length);

    return kinds.length
      ? [{ name: 'parameters', type: inline(object(kinds)) }]
      : [];
  }

  private convertParameter(
    { schema }: OpenApiParameter,
    path: string
  ): TypeNode {
    return schema ? this.schemas.convert(schema, { path }) : STRING;
  }

  private convertRequestBody(
    { content = {} }: OpenApiRequestBody,
    path: string
  ): TypeNode {
    const members = this.convertContent(content, path);
    return object([
      {
        name: 'content',
        type: object(
          members.length
            ? members
            : [{ name: '*/*', type: NEVER, optional: true }]
        )
      }
    ]);
  }

  private convertResponses(
    responses: Record<string, Referenced<OpenApiResponse>>,
    path: string
  ): TypeNode {
    if (!Object.keys(responses).length) {
      return NEVER;
    }
    const errors = errorMembers(responses);
    const set = this.errorSets.get(setKey(errors));
    const shared = set && set.count > 1;

    const members = Object.entries(responses)
      .filter(
        ([status]) => !shared || !errors.some(({ name }) => name === status)
      )
      .map(([status, response]) => ({
        name: status,
        type: this.schemas.convertPart(response, (part) =>
          this.convertResponse(part, `${path}/${status}`)
        ),
        docs: annotationDocs(response)
      }));
    if (!shared) {
      return object(members);
    }

    this.errorsName ??= this.registry.claim(ERROR_RESPONSES);
    set.name ??= `${this.errorsName}${++this.declaredSets}`;
    return intersection([
      members.length ? inline(object(members)) : UNKNOWN,
      reference(set.name)
    ]);
  }

  private convertResponse(
    { headers, content = {} }: OpenApiResponse,
    path: string
  ): TypeNode {
    const body = this.convertContent(content, path);
    if (!headers && body.length === 0) {
      return this.helper('EmptyResponse');
    }
    if (!headers && body.length === 1) {
      return this.convertBody(body[0]);
    }

    return object([
      {
        name: 'headers',
        type: object([
          ...Object.entries(headers ?? {}).map(([name, header]) => {
            const resolved = this.schemas.resolve(header);
            return {
              name,
              type: this.schemas.convertPart(header, (part) =>
                this.convertHeader(part, `${path}/headers/${name}`)
              ),
              optional: !resolved.required,
              docs: annotationDocs(resolved)
            };
          }),
          { name: 'name: string', type: UNKNOWN, index: true }
        ])
      },
      body.length
        ? { name: 'content', type: object(body) }
        : { name: 'content', type: NEVER, optional: true }
    ]);
  }

  /** The helper of a response with a body of one media type. */
  private convertBody({ name: mediaType, type }: TypeMember): TypeNode {
    if (mediaType === 'application/json') {
      return this.helper('JsonResponse', type);
    }

    const [problem, narrowed] = type.kind === 'intersection' ? type.types : [];
    const [code] = narrowed?.kind === 'object' ? narrowed.members : [];
    if (
      mediaType === 'application/problem+json' &&
      code?.name === 'code' &&
      !code.optional
    ) {
      const problemType = printType(problem, { comments: false });
      this.problemType ??= problemType;
      if (problemType === this.problemType) {
        return this.helper('ProblemResponse', code.type);
      }
    }
    return this.helper(
      'ContentResponse',
      text(JSON.stringify(mediaType)),
      type
    );
  }

  private convertHeader(
    { schema, content }: OpenApiHeader,
    path: string
  ): TypeNode {
    const [media] = Object.values(content ?? {});
    return this.schemas.convert(schema ?? media?.schema, { path });
  }

  private convertContent(
    content: Record<string, OpenApiMediaType>,
    path: string
  ): TypeMember[] {
    return Object.entries(content).map(([mediaType, { schema }]) => ({
      name: mediaType,
      type: this.schemas.convert(schema, {
        path: `${path}/content/${mediaType}`
      })
    }));
  }

  private helper(helper: keyof typeof HELPERS, ...args: TypeNode[]): TypeNode {
    const name = this.helpers.get(helper) ?? this.registry.claim(helper);
    this.helpers.set(helper, name);
    return inline(reference(name, ...args));
  }
}

/** The error responses of an operation referring to the shared ones of the document. */
function errorMembers(
  responses: Record<string, Referenced<OpenApiResponse>>
): TypeMember[] {
  return Object.entries(responses).flatMap(([status, response]) =>
    ERROR_STATUS.test(status) && isComponentReference(response)
      ? [{ name: status, type: componentReference(response.$ref) }]
      : []
  );
}

function setKey(members: TypeMember[]): string {
  return printType(object(members), { comments: false });
}
