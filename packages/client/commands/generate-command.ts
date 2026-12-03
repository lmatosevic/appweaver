import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import prettier from 'prettier';
import {
  Command,
  InvalidArgumentError,
  InvalidOptionArgumentError
} from 'commander';
import { generateClient, generateTypes } from '../generators';
import { parseSchemaUrl, readSchemaContent, toSchemaObject } from '../utils';
import { FRAMEWORKS } from '../constants';

/**
 * Registers the `generate` command, generating the types and the client class from an OpenAPI schema.
 *
 * @param {Command} program - The program to register the command on.
 */
export function generateCommand(program: Command): void {
  program
    .command('generate')
    .alias('g')
    .description(
      'Generate the TypeScript types and the client class of an OpenAPI schema.'
    )
    .argument(
      '<schema-path>',
      'Path or URL of the OpenAPI schema (JSON or YAML).',
      parseSchema
    )
    .option(
      '--types-only',
      'Generate the TypeScript types only, without the client class.'
    )
    .option(
      '--client-only',
      'Generate the client class only, without the TypeScript types.'
    )
    .option(
      '-o, --output-path <path>',
      'Output path of both the TypeScript types and the client class.',
      './generated/client.ts'
    )
    .option(
      '--types-path <path>',
      'Output path of the TypeScript types, the output path for a single file. (default: the output path ending with .types.ts)'
    )
    .option(
      '--client-path <path>',
      'Output path of the client class. (default: the output path)'
    )
    .option(
      '--client-name <name>',
      'Name of the client class. (default: from the OpenAPI schema title)'
    )
    .option(
      '--framework <framework>',
      `Framework of the client class (${FRAMEWORKS.join(', ')}).`,
      parseFramework,
      'fetch'
    )
    .option(
      '--no-types',
      'Generate an untyped client class, without the TypeScript types.'
    )
    .option(
      '--comments',
      'Keep the descriptions and the constraints of the schema as doc comments of the types.'
    )
    .action(async (schemaPath: string, _, command: Command) => {
      const outputPath = command.getOptionValue('outputPath');
      const typesOnly = command.getOptionValue('typesOnly');
      const typesPath =
        command.getOptionValue('typesPath') ||
        (typesOnly ? outputPath : typesPathOf(outputPath));
      const clientPath = command.getOptionValue('clientPath') || outputPath;
      const clientName = command.getOptionValue('clientName');
      const framework = command.getOptionValue('framework');
      const clientOnly = command.getOptionValue('clientOnly');
      const noTypes = !command.getOptionValue('types');
      const cwd = process.cwd();

      const schemaContent = await readSchemaContent(schemaPath);
      const schemaObject = await toSchemaObject(schemaContent);

      if (!clientOnly && !noTypes) {
        const typesContent = await generateTypes(schemaObject, {
          declaration: typesPath.endsWith('.d.ts'),
          comments: !!command.getOptionValue('comments')
        });
        await formatAndWriteFile(
          typesPath,
          typesContent,
          typesOnly || typesPath !== clientPath
        );

        console.log(`Generated types to ${path.relative(cwd, typesPath)}`);
      }

      if (!typesOnly) {
        const typesImportPath =
          typesPath === clientPath
            ? undefined
            : relativePathFrom(clientPath, typesPath);
        const clientContent = await generateClient(
          schemaObject,
          clientName,
          framework,
          typesImportPath,
          noTypes
        );
        await formatAndWriteFile(
          clientPath,
          clientContent,
          true,
          typesPath === clientPath
        );

        console.log(`Generated client to ${path.relative(cwd, clientPath)}`);
      }
    });
}

/**
 * Returns the default path of the types of a client: its path ending with `.types.ts` (`client.ts` →
 * `client.types.ts`).
 *
 * @param {string} outputPath - The output path of the client.
 * @return {string} The path of the types.
 */
export function typesPathOf(outputPath: string): string {
  const extension = /(\.d)?\.[cm]?ts$/.exec(outputPath)?.[0] ?? '';
  return `${outputPath.slice(0, outputPath.length - extension.length)}.types${extension || '.ts'}`;
}

async function formatAndWriteFile(
  filePath: string,
  content: string,
  addGeneratedComment: boolean = true,
  appendIfExists: boolean = false
): Promise<void> {
  const dirPath = path.resolve(path.dirname(filePath));

  const dirExists = await pathExists(dirPath);
  if (!dirExists) {
    await fsp.mkdir(dirPath, { recursive: true });
  }

  const prettierConfig = await prettier.resolveConfig(filePath);
  let formattedContent = await prettier.format(content, {
    ...(prettierConfig ?? { singleQuote: true, trailingComma: 'none' }),
    filepath: filePath
  });

  const fileExists = await pathExists(filePath);
  if (appendIfExists && fileExists) {
    const existingContent = await fsp.readFile(filePath, 'utf8');
    formattedContent = formattedContent + '\n' + existingContent;
  }

  if (addGeneratedComment) {
    formattedContent =
      '// Generated by Appweaver. Please do not edit this file manually.\n\n' +
      formattedContent;
  }

  await fsp.writeFile(filePath, formattedContent, 'utf8');
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath, fsp.constants.F_OK);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Returns the import path of a file relative to the directory of another one, without the TypeScript extension.
 *
 * @param {string} firstPath - The importing file.
 * @param {string} otherPath - The imported file.
 * @return {string} The relative import path, using forward slashes.
 */
export function relativePathFrom(firstPath: string, otherPath: string): string {
  const firstDir = path.dirname(path.resolve(firstPath));
  const otherAbs = path.resolve(otherPath);

  let rel = path.relative(firstDir, otherAbs);

  if (!rel.startsWith('.') && rel !== '') {
    rel = `.${path.sep}${rel}`;
  } else if (rel === '') {
    rel = '.';
  }

  if (rel.endsWith('.ts')) {
    rel = rel.replace('.d.ts', '.ts').replace('.ts', '');
  }

  return rel.replace(/\\/g, '/');
}

/**
 * Validates the schema argument: an `http`, `https`, or `file` URL, or an existing file path.
 *
 * @param {string} value - The schema argument.
 * @return {string} The unchanged argument.
 * @throws {InvalidArgumentError} If the URL protocol is unsupported or the file does not exist.
 */
export function parseSchema(value: string): string {
  const schemaUrl = parseSchemaUrl(value);

  if (schemaUrl) {
    if (!['http:', 'https:', 'file:'].includes(schemaUrl.protocol)) {
      throw new InvalidArgumentError(
        `Unsupported schema URL protocol: ${schemaUrl.protocol}`
      );
    }
    return value;
  }

  if (!fs.existsSync(value)) {
    throw new InvalidArgumentError(
      `Schema path "${value}" does not exist or is not a valid URL.`
    );
  }

  return value;
}

function parseFramework(value: string): string {
  const lowerFramework = value.toLowerCase();
  if (!FRAMEWORKS.includes(lowerFramework as any)) {
    throw new InvalidOptionArgumentError(
      `Must be one of following: ${FRAMEWORKS.join(', ')}.`
    );
  }

  return lowerFramework;
}
