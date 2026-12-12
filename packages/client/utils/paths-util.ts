import ts from 'typescript';

/** The methods of a path item, every other member of it being shared by its operations. */
const HTTP_METHODS = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace'
]);

/** The status of an error response, whose references are declared once per set the operations share. */
const ERROR_STATUS = /^(?:[45]\d\d|[45]XX|default)$/;

/** The helpers a compacted response refers to, by the name they are declared under before a collision is resolved. */
const HELPERS = {
  JsonResponse: (name: string) =>
    [
      '/** A response with a JSON body. */',
      `export type ${name}<T> = { headers: { [name: string]: unknown }; content: { "application/json": T } };`
    ].join('\n'),
  ContentResponse: (name: string) =>
    [
      '/** A response with a body of another media type, i.e. a file or an event stream. */',
      `export type ${name}<Media extends string, T> = { headers: { [name: string]: unknown }; content: { [K in Media]: T } };`
    ].join('\n'),
  EmptyResponse: (name: string) =>
    [
      '/** A response without a body. */',
      `export type ${name} = { headers: { [name: string]: unknown }; content?: never };`
    ].join('\n')
} as const;

/** The name of the helper of the problem details responses, whose declaration names the problem details type. */
const PROBLEM_HELPER = 'ProblemResponse';

/** The name of the types holding a set of error responses the operations share, followed by its number. */
const ERROR_RESPONSES = 'ErrorResponses';

/** The `paths` and `components` of the generated types, compacted, and the declarations they refer to. */
export interface CompactPaths {
  ast: ts.Node[];
  declarations: string;
}

/**
 * Compacts the `paths` and the shared responses of the types `openapi-typescript` generates, with the same types for
 * `openapi-fetch`:
 *
 * - the members typed `never` (`query?: never`, `put?: never`, `requestBody?: never`) are left out, and the parameters
 *   of a path or an operation holding none of them
 * - a response of one media type is written with a helper: `JsonResponse<MovieSingle>`,
 *   `ProblemResponse<'RESOURCE_NOT_FOUND'>`, `ContentResponse<'text/csv', string>` or `EmptyResponse`
 * - the error responses the operations share are declared once (`ErrorResponses1`, ...), the responses of an operation
 *   becoming `{ 200: JsonResponse<MovieSingle> } & ErrorResponses1`
 * - the parameters, the request body and the arguments of a helper are printed on one line, Prettier breaking the
 *   ones too long for it
 *
 * The documentation of the operations and the responses is kept, and with `comments`, the parts holding documentation
 * of their own are left on several lines.
 *
 * @param {ts.Node[]} ast - The generated types.
 * @param {Set<string>} taken - The names of the types of the schema, which the helpers are not declared under.
 * @param {boolean} comments - Whether the documentation is kept, otherwise left out of the compacted parts.
 * @return {CompactPaths} The compacted types, and the declarations of the helpers and the error responses they use.
 */
export function compactPaths(
  ast: ts.Node[],
  taken: Set<string>,
  comments: boolean
): CompactPaths {
  const printer = ts.createPrinter({ removeComments: true });
  const file = ts.createSourceFile('_.ts', '', ts.ScriptTarget.Latest);
  const print = (node: ts.Node) =>
    printer.printNode(ts.EmitHint.Unspecified, node, file);

  const names = new Map<string, string>();
  const declare = (helper: string): string => {
    let name = names.get(helper);
    if (!name) {
      name = helper;
      while (taken.has(name)) {
        name = `${name}_`;
      }
      taken.add(name);
      names.set(helper, name);
    }
    return name;
  };
  // The type of the problem details the error responses intersect with their codes, the first one met
  let problemType: string | undefined;

  const compactResponse = (type: ts.TypeNode): ts.TypeNode => {
    if (!ts.isTypeLiteralNode(type) || type.members.length !== 2) {
      return type;
    }
    const headers = member(type, 'headers');
    const content = member(type, 'content');
    if (!headers?.type || !content?.type || !isAnyHeaders(headers.type)) {
      return type;
    }
    if (content.questionToken && isNever(content.type)) {
      return reference(declare('EmptyResponse'));
    }
    if (
      !ts.isTypeLiteralNode(content.type) ||
      content.type.members.length !== 1 ||
      hasComments(comments, content.type.members[0])
    ) {
      return type;
    }

    const media = content.type.members[0];
    const mediaType = ts.isPropertySignature(media)
      ? propertyName(media)
      : undefined;
    if (
      !mediaType ||
      !ts.isPropertySignature(media) ||
      !media.type ||
      media.questionToken
    ) {
      return type;
    }
    const body = singleLine(comments, media.type);
    if (mediaType === 'application/json') {
      return reference(declare('JsonResponse'), body);
    }

    const code = problemCode(comments, body);
    if (mediaType === 'application/problem+json' && code) {
      problemType ??= code.problem;
      if (code.problem === problemType) {
        return reference(
          declare(PROBLEM_HELPER),
          singleLine(comments, code.code)
        );
      }
    }
    return reference(
      declare('ContentResponse'),
      ts.factory.createLiteralTypeNode(
        ts.factory.createStringLiteral(mediaType)
      ),
      body
    );
  };

  // The error responses of every operation, counted to declare once the sets two operations share
  const errorSets = new Map<string, { count: number; name?: string }>();
  const errorMembers = (responses: ts.TypeLiteralNode) =>
    responses.members.filter(
      (m): m is ts.PropertySignature =>
        ts.isPropertySignature(m) &&
        ERROR_STATUS.test(propertyName(m) ?? '') &&
        !!m.type &&
        ts.isIndexedAccessTypeNode(m.type) &&
        !hasComments(comments, m)
    );
  const errorKey = (members: ts.PropertySignature[]) =>
    members.map(print).join('\n');
  const errorDeclarations: string[] = [];

  const compactOperation = (operation: ts.TypeLiteralNode): ts.TypeNode => {
    const members: ts.TypeElement[] = [];
    for (const m of operation.members) {
      if (isNeverMember(m)) {
        continue;
      }
      const name = ts.isPropertySignature(m) ? propertyName(m) : undefined;
      if (name === 'parameters' && ts.isPropertySignature(m)) {
        const parameters = compactParameters(comments, m.type);
        if (parameters) {
          members.push(withType(m, parameters));
        }
      } else if (name === 'requestBody' && ts.isPropertySignature(m)) {
        members.push(withType(m, singleLine(comments, m.type!)));
      } else if (
        name === 'responses' &&
        ts.isPropertySignature(m) &&
        m.type &&
        ts.isTypeLiteralNode(m.type)
      ) {
        members.push(withType(m, compactResponses(m.type)));
      } else {
        members.push(m);
      }
    }
    return ts.factory.createTypeLiteralNode(members);
  };

  const compactResponses = (responses: ts.TypeLiteralNode): ts.TypeNode => {
    const errors = errorMembers(responses);
    const set = errors.length ? errorSets.get(errorKey(errors)) : undefined;
    const shared = set && set.count > 1;
    const members = responses.members
      .filter((m) => !shared || !errors.includes(m as ts.PropertySignature))
      .map((m) =>
        ts.isPropertySignature(m) && m.type
          ? withType(m, compactResponse(m.type))
          : m
      );
    if (!shared) {
      return ts.factory.createTypeLiteralNode(members);
    }

    if (!set.name) {
      set.name = `${declare(ERROR_RESPONSES)}${errorDeclarations.length + 1}`;
      errorDeclarations.push(
        `export type ${set.name} = {\n${errors.map(print).join('\n')}\n};`
      );
    }
    const errorsType = reference(set.name);
    return members.length
      ? ts.factory.createIntersectionTypeNode([
          singleLine(comments, ts.factory.createTypeLiteralNode(members)),
          errorsType
        ])
      : errorsType;
  };

  const compactPathItem = (item: ts.TypeLiteralNode): ts.TypeNode => {
    const members: ts.TypeElement[] = [];
    for (const m of item.members) {
      if (isNeverMember(m)) {
        continue;
      }
      if (!ts.isPropertySignature(m) || !m.type) {
        members.push(m);
        continue;
      }
      const name = propertyName(m) ?? '';
      if (name === 'parameters') {
        const parameters = compactParameters(comments, m.type);
        if (parameters) {
          members.push(withType(m, parameters));
        }
      } else if (HTTP_METHODS.has(name) && ts.isTypeLiteralNode(m.type)) {
        members.push(withType(m, compactOperation(m.type)));
      } else {
        members.push(m);
      }
    }
    return ts.factory.createTypeLiteralNode(members);
  };

  // Count the sets of error responses first, so a set is declared once only when two operations share it
  const pathItems = (node: ts.Node) =>
    ts.isTypeAliasDeclaration(node) &&
    node.name.text === 'paths' &&
    ts.isTypeLiteralNode(node.type)
      ? node.type.members
      : [];
  for (const item of ast.flatMap(pathItems)) {
    if (!ts.isPropertySignature(item) || !item.type) {
      continue;
    }
    for (const operation of typeLiteralMembers(item.type)) {
      const responses = typeLiteralMembers(
        ts.isPropertySignature(operation) &&
          HTTP_METHODS.has(propertyName(operation) ?? '')
          ? operation.type
          : undefined
      ).find(
        (m) => ts.isPropertySignature(m) && propertyName(m) === 'responses'
      );
      const type = responses && (responses as ts.PropertySignature).type;
      const errors =
        type && ts.isTypeLiteralNode(type) ? errorMembers(type) : [];
      if (errors.length) {
        const set = errorSets.get(errorKey(errors)) ?? { count: 0 };
        set.count++;
        errorSets.set(errorKey(errors), set);
      }
    }
  }

  const compacted = ast.map((node) => {
    if (!ts.isTypeAliasDeclaration(node) || !ts.isTypeLiteralNode(node.type)) {
      return node;
    }
    if (node.name.text === 'paths') {
      return withAliasType(
        node,
        mapMembers(node.type, (type) =>
          ts.isTypeLiteralNode(type) ? compactPathItem(type) : type
        )
      );
    }
    if (node.name.text === 'components') {
      return withAliasType(
        node,
        mapMembers(node.type, (type, name) =>
          name === 'responses' && ts.isTypeLiteralNode(type)
            ? mapMembers(type, compactResponse)
            : type
        )
      );
    }
    return node;
  });

  const helpers = [...names]
    .filter(([helper]) => helper !== ERROR_RESPONSES)
    .map(([helper, name]) =>
      helper === PROBLEM_HELPER
        ? [
            '/** An error response, its problem details narrowed to the error codes of the route. */',
            `export type ${name}<Code extends string> = { headers: { [name: string]: unknown }; content: { "application/problem+json": ${problemType} & { code: Code } } };`
          ].join('\n')
        : HELPERS[helper as keyof typeof HELPERS](name)
    );
  if (errorDeclarations.length) {
    errorDeclarations.unshift(
      '/** The error responses the operations share, by status. */'
    );
  }

  return {
    ast: compacted,
    declarations: [...helpers, ...errorDeclarations].join('\n\n')
  };
}

/** The parameters of a path or an operation without the kinds it has none of, undefined when it has none at all. */
function compactParameters(
  comments: boolean,
  type: ts.TypeNode | undefined
): ts.TypeNode | undefined {
  if (!type || !ts.isTypeLiteralNode(type)) {
    return type;
  }
  const members = type.members.filter((m) => !isNeverMember(m));
  return members.length
    ? singleLine(comments, ts.factory.createTypeLiteralNode(members))
    : undefined;
}

/** The code of a problem details body, `ProblemDetails & { code: ... }`, with the type of the problem details. */
function problemCode(
  comments: boolean,
  body: ts.TypeNode
): { problem: string; code: ts.TypeNode } | undefined {
  if (!ts.isIntersectionTypeNode(body) || body.types.length !== 2) {
    return undefined;
  }
  const [problem, narrowed] = body.types;
  if (!ts.isTypeLiteralNode(narrowed) || narrowed.members.length !== 1) {
    return undefined;
  }
  const code = member(narrowed, 'code');
  if (!code?.type || code.questionToken || hasComments(comments, code)) {
    return undefined;
  }
  const printer = ts.createPrinter();
  const file = ts.createSourceFile('_.ts', '', ts.ScriptTarget.Latest);
  return {
    problem: printer.printNode(ts.EmitHint.Unspecified, problem, file),
    code: code.type
  };
}

/** The members of a type literal, none of another type. */
function typeLiteralMembers(
  type: ts.TypeNode | undefined
): readonly ts.TypeElement[] {
  return type && ts.isTypeLiteralNode(type) ? type.members : [];
}

/** A type literal whose property types are replaced, the documentation of every property kept. */
function mapMembers(
  type: ts.TypeLiteralNode,
  map: (type: ts.TypeNode, name: string) => ts.TypeNode
): ts.TypeLiteralNode {
  return ts.factory.updateTypeLiteralNode(
    type,
    ts.factory.createNodeArray(
      type.members.map((m) =>
        ts.isPropertySignature(m) && m.type
          ? withType(m, map(m.type, propertyName(m) ?? ''))
          : m
      )
    )
  );
}

/** A property of a type literal, by its name. */
function member(
  type: ts.TypeLiteralNode,
  name: string
): ts.PropertySignature | undefined {
  return type.members.find(
    (m): m is ts.PropertySignature =>
      ts.isPropertySignature(m) && propertyName(m) === name
  );
}

/** The name of a property, written as an identifier, a string or a number. */
function propertyName(property: ts.PropertySignature): string | undefined {
  const name = property.name;
  return ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name)
    ? name.text
    : undefined;
}

/** A property of the same name and documentation, of another type. */
function withType(
  property: ts.PropertySignature,
  type: ts.TypeNode
): ts.PropertySignature {
  return ts.factory.updatePropertySignature(
    property,
    property.modifiers,
    property.name,
    property.questionToken,
    type
  );
}

/** A type alias of the same name and documentation, of another type. */
function withAliasType(
  alias: ts.TypeAliasDeclaration,
  type: ts.TypeNode
): ts.TypeAliasDeclaration {
  return ts.factory.updateTypeAliasDeclaration(
    alias,
    alias.modifiers,
    alias.name,
    alias.typeParameters,
    type
  );
}

/** A reference to a generic type. */
function reference(name: string, ...args: ts.TypeNode[]): ts.TypeNode {
  return ts.factory.createTypeReferenceNode(
    name,
    args.length ? args : undefined
  );
}

/** Whether a member is an optional property typed `never`, which a type of `openapi-fetch` does without. */
function isNeverMember(m: ts.TypeElement): boolean {
  return (
    ts.isPropertySignature(m) &&
    !!m.questionToken &&
    !!m.type &&
    isNever(m.type)
  );
}

function isNever(type: ts.TypeNode): boolean {
  return type.kind === ts.SyntaxKind.NeverKeyword;
}

/** Whether a type is the `{ [name: string]: unknown }` of the headers of a response declaring none. */
function isAnyHeaders(type: ts.TypeNode): boolean {
  if (!ts.isTypeLiteralNode(type) || type.members.length !== 1) {
    return false;
  }
  const [signature] = type.members;
  return (
    ts.isIndexSignatureDeclaration(signature) &&
    signature.type.kind === ts.SyntaxKind.UnknownKeyword
  );
}

/** Whether a node, or one below it, holds documentation kept in the types. */
function hasComments(comments: boolean, node: ts.Node): boolean {
  let found = comments && !!ts.getSyntheticLeadingComments(node)?.length;
  if (comments && !found) {
    ts.forEachChild(node, (child) => {
      found ||= hasComments(comments, child);
    });
  }
  return found;
}

/**
 * Prints a type on one line, the type literals below it included, so Prettier breaks it only when it is too long. A
 * type holding documentation is left on several lines with `comments`, and its documentation left out without.
 */
function singleLine<T extends ts.Node>(comments: boolean, node: T): T {
  if (hasComments(comments, node)) {
    return node;
  }
  const visit = (child: ts.Node) => {
    ts.setSyntheticLeadingComments(child, undefined);
    if (ts.isTypeLiteralNode(child)) {
      ts.setEmitFlags(child, ts.EmitFlags.SingleLine);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return node;
}
