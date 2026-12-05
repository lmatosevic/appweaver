import fs from 'node:fs';
import path from 'node:path';
import { capitalize, snakeToCamelCase } from '@appweaver/common';

/** The files of a new resource, keyed by their path relative to the project root. */
export type ResourceFiles = Record<string, string>;

/** The parts of a resource besides its model. */
export type ResourceParts = {
  routes: boolean;
  service: boolean;
  policy: boolean;
};

const RESOURCE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * Creates the files of a resource in `<sourcePath>/resources/<name>/`, where the default patterns of
 * `resource.modelPattern` and the others find them: the model, and the routes, service and policy asked for.
 *
 * @param {string} name - The kebab-case name of the resource, i.e. `blog-post` for the `BlogPost` model.
 * @param {ResourceParts} parts - The files besides the model.
 * @param {string} [sourcePath='./src'] - The source directory of the project.
 * @return {ResourceFiles} The files of the resource.
 * @throws {Error} When the name is not kebab-case.
 */
export function resourceFiles(
  name: string,
  parts: ResourceParts,
  sourcePath: string = './src'
): ResourceFiles {
  if (!RESOURCE_NAME.test(name)) {
    throw new Error(
      `Resource name must be kebab-case and singular, i.e. product or blog-post: ${name}`
    );
  }

  const modelName = capitalize(snakeToCamelCase(name, '-'));
  const directory = path.join(sourcePath, 'resources', name);
  const files: ResourceFiles = {
    [path.join(directory, 'model.ts')]:
      `import { createModel } from '@appweaver/data';

export default createModel({
  name: '${modelName}',
  scalars: {
    name: {
      type: 'string',
      maxLength: 255,
      example: 'My ${name.replace(/-/g, ' ')}'
    }
  }
});
`
  };

  if (parts.routes) {
    files[path.join(directory, 'routes.ts')] =
      `import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: '${modelName}',
  path: '/${pluralize(name)}',
  // Every route of the resource, for the admins only. A route opens with its own
  // config, i.e. find: { public: true }, or query: { roles: ['Admin', 'Editor'] }
  defaults: {
    roles: ['Admin']
  }
});
`;
  }

  if (parts.service) {
    files[path.join(directory, 'service.ts')] =
      `import { createService } from '@appweaver/data';

export default createService({
  modelName: '${modelName}',
  // Runs before the record is written, i.e. to derive or check a value
  beforeCreate: (data) => {
    data.name = data.name.trim();
  }
});
`;
  }

  if (parts.policy) {
    files[path.join(directory, 'policy.ts')] =
      `import { createPolicy, hasRole } from '@appweaver/data';

export default createPolicy({
  modelName: '${modelName}',
  // The records a user reads, added to every find, query and export. A null
  // user is an anonymous request: the application's own calls skip the policies
  readRestrictions: (user) => {
    if (!user) {
      return { id: { in: [] } };
    }
    return hasRole(user, 'Admin') ? null : { createdById: user.id };
  }
});
`;
  }

  return files;
}

/**
 * Writes the files of a new resource, refusing to overwrite an existing file.
 *
 * @param {string} rootPath - The project root.
 * @param {ResourceFiles} files - The files of the resource.
 * @throws {Error} When a file of the resource exists.
 */
export function writeResourceFiles(
  rootPath: string,
  files: ResourceFiles
): void {
  const existing = Object.keys(files).filter((file) =>
    fs.existsSync(path.join(rootPath, file))
  );
  if (existing.length > 0) {
    throw new Error(`Resource files exist already: ${existing.join(', ')}`);
  }
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(rootPath, file)), { recursive: true });
    fs.writeFileSync(path.join(rootPath, file), content);
  }
}

/** The plural of the last word of a kebab-case name, the path of its routes. */
export function pluralize(name: string): string {
  if (/[^aeiou]y$/.test(name)) {
    return `${name.slice(0, -1)}ies`;
  }
  if (/(s|x|z|ch|sh)$/.test(name)) {
    return `${name}es`;
  }
  return `${name}s`;
}
