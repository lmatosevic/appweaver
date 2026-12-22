import {
  ACCOUNT_MODULE_TYPE,
  AUTH_MODULE_TYPE,
  ERROR_CODE_TYPE_NAME,
  HEALTH_MODULE_TYPE,
  PAYMENTS_MODULE_TYPE,
  PROBLEM_DETAILS_TITLE,
  REALTIME_MODULE_TYPE,
  TWO_FACTOR_MODULE_TYPE
} from '../../constants';
import { OpenApiDocument, OpenApiSchema, OpenApiSchemaNode } from '../../types';
import { propertyKey } from './type-node';

/** The names the generated types declare or use themselves. */
const RESERVED_NAMES = [
  'paths',
  'webhooks',
  'components',
  'operations',
  'File',
  'Omit',
  'Partial',
  'Pick',
  'Record',
  'Uint8Array',
  AUTH_MODULE_TYPE,
  ACCOUNT_MODULE_TYPE,
  TWO_FACTOR_MODULE_TYPE,
  HEALTH_MODULE_TYPE,
  PAYMENTS_MODULE_TYPE,
  REALTIME_MODULE_TYPE
];

/** The key an Appweaver API gives a schema, the name of the schema being its title. */
const APPWEAVER_KEY = /^def-\d+$/;

/** The characters a word of a name does not hold, and the first character of the next word. */
const WORD_BREAK = /[^\w$]+(.)?/g;

/** A schema of the document declared as a type of its own. */
export interface NamedType {
  name: string;
  schema: OpenApiSchemaNode;
}

/** The names and the values of the members of an enum. */
export type EnumMembers = [name: string, value: string | number][];

/**
 * The names of the generated types: the schemas of the document with a name of their own, the enums and the helpers.
 * A name is given once, so no two declarations share it.
 */
export class TypeRegistry {
  /** The members of every enum, by its name. */
  readonly enums = new Map<string, EnumMembers>();
  /** The schemas with a type of their own, by their key in the document. */
  readonly namedTypes = new Map<string, NamedType>();

  private readonly names = new Set<string>(RESERVED_NAMES);

  /**
   * Names the schemas of an Appweaver API after their title, and the hoisted ones after their key. The schemas of
   * another API are read from `components` by their key.
   *
   * @param {OpenApiDocument} document - The document.
   * @param {string[]} hoisted - The keys of the hoisted schemas.
   */
  constructor(document: OpenApiDocument, hoisted: string[]) {
    const byTitle = new Map<string, NamedType>();

    for (const [key, schema] of Object.entries(
      document.components?.schemas ?? {}
    )) {
      const title = hoisted.includes(key)
        ? key
        : APPWEAVER_KEY.test(key) && (schema as OpenApiSchema).title;
      if (!title || !/^[A-Za-z_$][\w$]*$/.test(title)) {
        continue;
      }

      const declared = byTitle.get(title);
      const type =
        declared && JSON.stringify(declared.schema) === JSON.stringify(schema)
          ? declared
          : { name: this.claim(title), schema };
      byTitle.set(title, declared ?? type);
      this.namedTypes.set(key, type);
    }
  }

  /**
   * Takes a name for a declaration.
   *
   * @param {string} name - The name.
   * @return {string} The name, followed by a `_` when another declaration has it.
   */
  claim(name: string): string {
    let free = name;
    while (this.names.has(free)) {
      free = `${free}_`;
    }
    this.names.add(free);
    return free;
  }

  /** Whether a schema has a type of the given name. */
  hasType(name: string): boolean {
    return [...this.namedTypes.values()].some((type) => type.name === name);
  }

  /**
   * Declares an enum, once for the ones of the same name and members.
   *
   * @param {string} path - The path of the schema of the enum, its name being the words of it.
   * @param {OpenApiSchema} schema - The schema, whose values are strings or numbers besides `null`.
   * @return {string} The name of the enum.
   */
  declareEnum(path: string, schema: OpenApiSchema): string {
    const members = enumMembers(schema);

    // The enum of a named schema takes the name of the schema
    if (this.hasType(path)) {
      this.enums.set(path, members);
      return path;
    }

    const name = enumName(path);
    const names =
      path === `${PROBLEM_DETAILS_TITLE}/code`
        ? [ERROR_CODE_TYPE_NAME, name]
        : [name, `${name}Enum`];
    const content = JSON.stringify(members);
    const existing = names.find(
      (candidate) => JSON.stringify(this.enums.get(candidate)) === content
    );
    if (existing) {
      return existing;
    }

    const free = this.claim(
      names.find((candidate) => !this.names.has(candidate)) ?? names[1]
    );
    this.enums.set(free, members);
    return free;
  }
}

/**
 * Prints an enum as a constant object and the type of its values, so both a member and its plain literal are accepted
 * wherever the enum is used:
 *
 * ```ts
 * export const SortDirection = { asc: 'asc', desc: 'desc' } as const;
 * export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];
 * ```
 *
 * @param {string} name - The name of the enum.
 * @param {EnumMembers} members - The members of the enum.
 * @param {boolean} [declaration] - Whether the object is declared without a value, for a declaration (`.d.ts`) file.
 * @return {string} The declarations.
 */
export function printEnum(
  name: string,
  members: EnumMembers,
  declaration: boolean = false
): string {
  const content = members.map(([member, value]) => {
    const property = `${propertyKey(member)}: ${JSON.stringify(value)}`;
    return declaration ? `  readonly ${property};` : `  ${property},`;
  });
  const constant = declaration
    ? `export declare const ${name}: {\n${content.join('\n')}\n};`
    : `export const ${name} = {\n${content.join('\n')}\n} as const;`;
  return `${constant}\nexport type ${name} = (typeof ${name})[keyof typeof ${name}];`;
}

/** The name of an enum from the path of its schema, i.e. `PostSingleStatus` from `PostSingle/status`. */
function enumName(path: string): string {
  const name = path
    .split('/')
    .map((segment) => segment.replace(/^_+/, ''))
    .join('/')
    .replace(WORD_BREAK, (_, next: string | undefined) =>
      (next ?? '').toUpperCase()
    );
  return /^\d/.test(name)
    ? `Value${name}`
    : name.charAt(0).toUpperCase() + name.slice(1);
}

/** The members of an enum, named after its values or the names its schema gives them. */
function enumMembers(schema: OpenApiSchema): EnumMembers {
  const names = schema['x-enum-varnames'] ?? schema['x-enumNames'];
  const members = new Map<string, string | number>();

  (schema.enum ?? []).forEach((value, index) => {
    if (typeof value !== 'string' && typeof value !== 'number') {
      return;
    }
    let name = memberName(names?.[index] ?? String(value));
    // Two values may differ only in the characters a name leaves out
    while (members.has(name) && members.get(name) !== value) {
      name = `${name}_`;
    }
    members.set(name, value);
  });
  return [...members];
}

/** The name of a member as an identifier, or the value when it holds no character an identifier can. */
function memberName(value: string): string {
  if (!/[\w$]/.test(value)) {
    return value;
  }
  return value
    .replace(/^(?=\d)/, 'Value')
    .replace(/^-/, 'ValueMinus')
    .replace(/\+/g, 'Plus')
    .replace(/[^\w$]+/g, '_');
}
