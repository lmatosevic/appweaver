/** A generated TypeScript type. */
export type TypeNode =
  | { kind: 'reference'; name: string; args: TypeNode[] }
  | { kind: 'array'; items: TypeNode }
  | { kind: 'tuple'; items: TypeNode[] }
  | { kind: 'union' | 'intersection'; types: TypeNode[] }
  | { kind: 'object'; members: TypeMember[] }
  | { kind: 'inline'; type: TypeNode };

/** A member of an object type. */
export interface TypeMember {
  /** The name of the property, or the parameter of an index signature (`key: string`). */
  name: string;
  type: TypeNode;
  optional?: boolean;
  readonly?: boolean;
  /** Whether the member is an index signature. */
  index?: boolean;
  /** The lines of the doc comment. */
  docs?: string[];
}

export const STRING = text('string');
export const NUMBER = text('number');
export const BOOLEAN = text('boolean');
export const NULL = text('null');
export const NEVER = text('never');
export const UNKNOWN = text('unknown');

/** A name TypeScript accepts without quotes. */
export const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const INDENT = '  ';

/** A type written as it is. */
export function text(value: string): TypeNode {
  return reference(value);
}

/** A reference to a declared type. */
export function reference(name: string, ...args: TypeNode[]): TypeNode {
  return { kind: 'reference', name, args };
}

export function array(items: TypeNode): TypeNode {
  return { kind: 'array', items };
}

export function tuple(items: TypeNode[]): TypeNode {
  return { kind: 'tuple', items };
}

export function object(members: TypeMember[]): TypeNode {
  return { kind: 'object', members };
}

/** A type printed on one line, unless it holds printed doc comments, so Prettier breaks it only when it is too long. */
export function inline(type: TypeNode): TypeNode {
  return { kind: 'inline', type };
}

/** A `Record<string, ...>`. */
export function record(value: TypeNode): TypeNode {
  return reference('Record', STRING, value);
}

/**
 * A union of the distinct given types, the nested unions flattened into it and `null` written last.
 *
 * @param {TypeNode[]} types - The types.
 * @return {TypeNode} The union, the type alone when only one is left, or `never` without any.
 */
export function union(types: TypeNode[]): TypeNode {
  const members = distinct(
    types.flatMap((type) => (type.kind === 'union' ? type.types : [type]))
  );
  if (members.includes(UNKNOWN)) {
    return UNKNOWN;
  }
  const nonNull = members.filter((type) => type !== NULL);
  return combine(
    'union',
    nonNull.length < members.length ? [...nonNull, NULL] : members,
    NEVER
  );
}

/**
 * An intersection of the distinct given types, without the `unknown` ones, which add nothing to it.
 *
 * @param {TypeNode[]} types - The types.
 * @return {TypeNode} The intersection, the type alone when only one is left, or `unknown` without any.
 */
export function intersection(types: TypeNode[]): TypeNode {
  const members = distinct(
    types.flatMap((type) =>
      type.kind === 'intersection' ? type.types : [type]
    )
  ).filter((type) => type !== UNKNOWN);
  return combine('intersection', members, UNKNOWN);
}

/**
 * The literal type of a JSON value.
 *
 * @param {unknown} value - The value.
 * @return {TypeNode} The type only the value satisfies.
 */
export function literal(value: unknown): TypeNode {
  if (value === null) {
    return NULL;
  }
  if (Array.isArray(value)) {
    return tuple(value.map(literal));
  }
  if (typeof value === 'object') {
    const members = Object.entries(value).map(([name, item]) => ({
      name,
      type: literal(item)
    }));
    return members.length ? object(members) : record(NEVER);
  }
  return text(JSON.stringify(value));
}

/** The name of a property as an object type or an object literal writes it. */
export function propertyKey(name: string): string {
  return IDENTIFIER.test(name) || /^(?:0|[1-9]\d*)$/.test(name)
    ? name
    : JSON.stringify(name);
}

/**
 * Prints a type.
 *
 * @param {TypeNode} type - The type.
 * @param {boolean} [comments] - Whether the doc comments are printed.
 * @return {string} The TypeScript source of the type.
 */
export function printType(type: TypeNode, comments: boolean = false): string {
  return print(type, comments, 0, false);
}

/** Prints the declaration of a type under a name. */
export function printDeclaration(
  name: string,
  type: TypeNode,
  comments: boolean = false
): string {
  return `export type ${name} = ${printType(type, comments)};`;
}

/**
 * Prints a doc comment.
 *
 * @param {string[]} lines - The lines of the comment, a line holding several being indented below its first one.
 * @param {string} [indent] - The indentation of the comment.
 * @return {string} The comment, ending with a line break, or an empty string without lines.
 */
export function printDocs(lines: string[], indent: string = ''): string {
  if (!lines.length) {
    return '';
  }
  const content = lines
    .map((line) => line.trim().replace(/\r?\n/g, '\n *     '))
    .join('\n * ')
    .replace(/\*\//g, '*\\/');
  const comment = content.includes('\n')
    ? `/**\n * ${content}\n */`
    : `/** ${content} */`;
  return `${comment.replace(/^/gm, indent)}\n`;
}

function print(
  type: TypeNode,
  comments: boolean,
  depth: number,
  singleLine: boolean
): string {
  const nested = (node: TypeNode) => print(node, comments, depth, singleLine);

  switch (type.kind) {
    case 'reference':
      return type.args.length
        ? `${type.name}<${type.args.map(nested).join(', ')}>`
        : type.name;
    case 'array':
      return isCombined(type.items)
        ? `(${nested(type.items)})[]`
        : `${nested(type.items)}[]`;
    case 'tuple':
      return `[${type.items.map(nested).join(', ')}]`;
    case 'union':
      return type.types.map(nested).join(' | ');
    case 'intersection':
      return type.types
        .map((node) =>
          node.kind === 'union' ? `(${nested(node)})` : nested(node)
        )
        .join(' & ');
    case 'inline':
      return print(
        type.type,
        comments,
        depth,
        singleLine || !comments || !hasDocs(type.type)
      );
    case 'object':
      return printObject(type.members, comments, depth, singleLine);
  }
}

function printObject(
  members: TypeMember[],
  comments: boolean,
  depth: number,
  singleLine: boolean
): string {
  if (!members.length) {
    return '{}';
  }
  if (singleLine) {
    const content = members.map((member) =>
      printMember(member, comments, depth, true)
    );
    return `{ ${content.join(' ')} }`;
  }
  const indent = INDENT.repeat(depth + 1);
  const content = members.map((member) => {
    const docs = comments ? printDocs(member.docs ?? [], indent) : '';
    return `${docs}${indent}${printMember(member, comments, depth + 1, false)}\n`;
  });
  return `{\n${content.join('')}${INDENT.repeat(depth)}}`;
}

function printMember(
  member: TypeMember,
  comments: boolean,
  depth: number,
  singleLine: boolean
): string {
  const name = member.index ? `[${member.name}]` : propertyKey(member.name);
  const type = print(member.type, comments, depth, singleLine);
  return `${member.readonly ? 'readonly ' : ''}${name}${member.optional ? '?' : ''}: ${type};`;
}

/** The types left after removing the ones equal to a previous one, their documentation aside. */
function distinct(types: TypeNode[]): TypeNode[] {
  if (types.length < 2) {
    return types;
  }
  const byText = new Map<string, TypeNode>();
  for (const type of types) {
    const key = printType(inline(type));
    if (!byText.has(key)) {
      byText.set(key, type);
    }
  }
  return [...byText.values()];
}

function combine(
  kind: 'union' | 'intersection',
  types: TypeNode[],
  empty: TypeNode
): TypeNode {
  return types.length > 1 ? { kind, types } : (types[0] ?? empty);
}

function isCombined(type: TypeNode): boolean {
  return type.kind === 'inline'
    ? isCombined(type.type)
    : type.kind === 'union' || type.kind === 'intersection';
}

/** Whether a type holds doc comments. */
function hasDocs(type: TypeNode): boolean {
  switch (type.kind) {
    case 'reference':
      return type.args.some(hasDocs);
    case 'array':
      return hasDocs(type.items);
    case 'tuple':
      return type.items.some(hasDocs);
    case 'inline':
      return hasDocs(type.type);
    case 'object':
      return type.members.some((m) => !!m.docs?.length || hasDocs(m.type));
    default:
      return type.types.some(hasDocs);
  }
}
