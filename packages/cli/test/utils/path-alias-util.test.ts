import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePathAliases } from '../../utils/path-alias-util';

describe('path-alias-util', () => {
  describe('resolvePathAliases', () => {
    let projectDir: string;

    const write = (file: string, content: unknown = '') => {
      const filePath = path.join(projectDir, file);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(
        filePath,
        typeof content === 'string' ? content : JSON.stringify(content)
      );
    };

    const read = (file: string) =>
      fs.readFileSync(path.join(projectDir, file), 'utf8');

    const config = (compilerOptions: Record<string, unknown>) =>
      write('tsconfig.json', {
        compilerOptions: { rootDir: './', outDir: './dist', ...compilerOptions }
      });

    const resolve = (
      params?: Parameters<typeof resolvePathAliases>[1],
      file: string = 'tsconfig.json'
    ) => resolvePathAliases(path.join(projectDir, file), params);

    beforeEach(() => {
      projectDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-alias-'))
      );
    });

    afterEach(() => {
      fs.rmSync(projectDir, { recursive: true, force: true });
    });

    test('replaces the aliases with the relative paths of their files', async () => {
      config({ paths: { '@/*': ['./src/*'], '@db/*': ['./database/*'] } });
      write('dist/src/users/model.js');
      write('dist/src/users/index.js');
      write('dist/database/client.js');
      write(
        'dist/src/main.js',
        [
          'const model_1 = require("@/users/model");',
          "const users = require('@/users');",
          'const client_1 = require("@db/client");'
        ].join('\n')
      );
      write(
        'dist/src/users/service.js',
        'const model_1 = require("@/users/model");\nconst client_1 = require("@db/client");'
      );

      expect(await resolve()).toBe(2);

      expect(read('dist/src/main.js')).toBe(
        [
          'const model_1 = require("./users/model");',
          "const users = require('./users');",
          'const client_1 = require("../database/client");'
        ].join('\n')
      );
      expect(read('dist/src/users/service.js')).toBe(
        'const model_1 = require("../users/model");\nconst client_1 = require("../../database/client");'
      );
    });

    test('replaces the aliases of every kind of import', async () => {
      config({ paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      write('dist/src/data.json', '{}');
      write(
        'dist/src/main.js',
        [
          'import a from "@/a";',
          "import '@/a';",
          'import"@/a";',
          'export * from "@/a";',
          'export { a } from"@/a";',
          'const lazy = import("@/a");',
          'const spaced = import( "@/a" );',
          "const chunk = import(/* the '@/a' chunk */ '@/a');",
          'const data = require("@/data.json");',
          'const file = require("@/a.js");',
          'declare module "@/a" {}'
        ].join('\n')
      );

      await resolve();

      expect(read('dist/src/main.js')).toBe(
        [
          'import a from "./a";',
          "import './a';",
          'import"./a";',
          'export * from "./a";',
          'export { a } from"./a";',
          'const lazy = import("./a");',
          'const spaced = import( "./a" );',
          "const chunk = import(/* the '@/a' chunk */ './a');",
          'const data = require("./data.json");',
          'const file = require("./a.js");',
          'declare module "./a" {}'
        ].join('\n')
      );
    });

    test('leaves the packages and what is not an import as it is', async () => {
      config({ paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      const code = [
        'const fastify = require("fastify");',
        'const path = require("node:path");',
        'const missing = require("@/missing");',
        'const dynamic = require("@/" + name);',
        'const text = "@/a";',
        'const relative = require("./a");',
        'required("@/a");'
      ].join('\n');
      write('dist/src/main.js', code);

      expect(await resolve()).toBe(0);
      expect(read('dist/src/main.js')).toBe(code);
    });

    test('replaces the aliases of the declaration and module files only', async () => {
      config({ paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      const code = 'import a from "@/a";';
      for (const file of [
        'main.js',
        'main.mjs',
        'main.cjs',
        'main.jsx',
        'main.d.ts',
        'main.d.mts',
        'main.d.cts',
        'main.d.tsx'
      ]) {
        write(`dist/src/${file}`, code);
      }
      for (const file of ['main.js.map', 'main.ts', 'main.json', 'main.txt']) {
        write(`dist/src/${file}`, code);
      }
      write('dist/node_modules/pkg/index.js', code);

      expect(await resolve()).toBe(8);

      expect(read('dist/src/main.d.mts')).toBe('import a from "./a";');
      expect(read('dist/src/main.js.map')).toBe(code);
      expect(read('dist/src/main.ts')).toBe(code);
      expect(read('dist/node_modules/pkg/index.js')).toBe(code);
    });

    test('replaces the aliases of a project compiled from its source directory', async () => {
      config({ rootDir: './src', paths: { '@/*': ['./src/*'] } });
      write('dist/b.js');
      write('dist/deep/a.js', 'const b_1 = require("@/b");');
      write('dist/main.js', 'const a_1 = require("@/deep/a");');

      await resolve();

      expect(read('dist/deep/a.js')).toBe('const b_1 = require("../b");');
      expect(read('dist/main.js')).toBe('const a_1 = require("./deep/a");');
    });

    test('finds the output of a project without a root directory', async () => {
      write('tsconfig.json', {
        compilerOptions: {
          outDir: 'dist',
          paths: { '@/*': ['./src/*'], '@lib/*': ['./lib/src/*'] }
        }
      });
      write('nested/tsconfig.json', {
        compilerOptions: { outDir: 'dist', paths: { '@/*': ['./src/*'] } }
      });
      // The root directory is the one of the config file, or the one the sources share
      write('dist/src/a.js');
      write('dist/src/main.js', 'require("@/a"); require("@lib/b");');
      write('dist/lib/src/b.js');
      write('nested/dist/a.js');
      write('nested/dist/main.js', 'require("@/a");');

      await resolve();
      await resolve(undefined, 'nested/tsconfig.json');

      expect(read('dist/src/main.js')).toBe(
        'require("./a"); require("../lib/src/b");'
      );
      expect(read('nested/dist/main.js')).toBe('require("./a");');
    });

    test('replaces an alias naming one file or directory', async () => {
      config({
        paths: {
          '@config': ['./src/config/index.ts'],
          '@lib': ['./src/lib'],
          '@types': ['./src/types.d.ts'],
          '@any/*': ['./src/config/index.ts']
        }
      });
      write('dist/src/config/index.js');
      write('dist/src/lib/index.js');
      write('dist/src/types.d.ts');
      write(
        'dist/src/main.js',
        'require("@config"); require("@lib"); require("@types"); require("@any/thing"); require("@lib/sub");'
      );
      write('dist/src/lib/sub/deep.js', 'require("@lib"); require("@config");');

      await resolve();

      expect(read('dist/src/main.js')).toBe(
        'require("./config/index.js"); require("./lib"); require("./types.d.ts"); require("./config/index.js"); require("@lib/sub");'
      );
      expect(read('dist/src/lib/sub/deep.js')).toBe(
        'require(".."); require("../../config/index.js");'
      );
    });

    test('picks the alias as the compiler does', async () => {
      config({
        paths: {
          '@/*': ['./src/*'],
          '@/config': ['./src/settings/index.ts'],
          '@/models/*': ['./src/domain/models/*'],
          '#*/model': ['./src/features/*/model.ts'],
          'feature-*': ['./src/features/feat-*'],
          '*': ['./src/vendor/*']
        }
      });
      write('dist/src/settings/index.js');
      write('dist/src/configuration/x.js');
      write('dist/src/domain/models/user.js');
      write('dist/src/models/legacy.js');
      write('dist/src/features/user/model.js');
      write('dist/src/features/feat-post.js');
      write('dist/src/vendor/lib.js');
      write(
        'dist/src/main.js',
        [
          'require("@/config");',
          'require("@/configuration/x");',
          'require("@/models/user");',
          'require("@/models/legacy");',
          'require("#user/model");',
          'require("feature-post");',
          'require("lib");',
          'require("fastify");'
        ].join('\n')
      );

      await resolve();

      expect(read('dist/src/main.js')).toBe(
        [
          'require("./settings/index.js");',
          'require("./configuration/x");',
          'require("./domain/models/user");',
          'require("@/models/legacy");',
          'require("./features/user/model.js");',
          'require("./features/feat-post");',
          'require("./vendor/lib");',
          'require("fastify");'
        ].join('\n')
      );
    });

    test('takes the first path of an alias whose file exists', async () => {
      config({
        paths: { '@shared/*': ['./src/shared/*', './src/fallback/*'] }
      });
      write('dist/src/shared/a.js');
      write('dist/src/fallback/b.js');
      write(
        'dist/src/main.js',
        'require("@shared/a"); require("@shared/b"); require("@shared/c");'
      );

      await resolve();

      expect(read('dist/src/main.js')).toBe(
        'require("./shared/a"); require("./fallback/b"); require("@shared/c");'
      );
    });

    test('replaces the imports from the base directory', async () => {
      config({ baseUrl: './src', paths: { '@utils/*': ['utils/*'] } });
      write('dist/src/utils/b.js');
      write('dist/src/utils/a.js', 'require("utils/b");');
      write(
        'dist/src/main.js',
        'require("@utils/a"); require("utils/b"); require("fastify"); require("./utils/a");'
      );

      await resolve();

      expect(read('dist/src/utils/a.js')).toBe('require("../utils/b");');
      expect(read('dist/src/main.js')).toBe(
        'require("./utils/a"); require("./utils/b"); require("fastify"); require("./utils/a");'
      );
    });

    test('replaces the aliases of the sources outside of the project', async () => {
      write('api/tsconfig.json', {
        compilerOptions: {
          rootDir: '..',
          outDir: './dist',
          paths: {
            '@shared/*': ['../shared/src/*'],
            '@built/*': ['../../built/lib/*'],
            '@pkg/*': ['./node_modules/pkg/lib/*']
          }
        }
      });
      write('api/dist/shared/src/s.js');
      write('api/node_modules/pkg/lib/p.js');
      write(
        'api/dist/api/src/main.js',
        'require("@shared/s"); require("@built/b"); require("@pkg/p");'
      );
      const builtDir = path.join(path.dirname(projectDir), 'built', 'lib');
      const builtFile = path.join(builtDir, `${path.basename(projectDir)}.js`);
      fs.mkdirSync(builtDir, { recursive: true });
      fs.writeFileSync(builtFile, '');
      write(
        'api/dist/api/src/other.js',
        `require("@built/${path.basename(projectDir)}");`
      );

      try {
        await resolve(undefined, 'api/tsconfig.json');
      } finally {
        fs.rmSync(builtFile);
      }

      expect(read('api/dist/api/src/main.js')).toBe(
        'require("../../shared/src/s"); require("@built/b"); require("../../../node_modules/pkg/lib/p");'
      );
      expect(read('api/dist/api/src/other.js')).toBe(
        `require("../../../../../built/lib/${path.basename(projectDir)}");`
      );
    });

    test('finds the sources outside of a project without a root directory', async () => {
      write('api/tsconfig.json', {
        compilerOptions: {
          outDir: './dist',
          paths: {
            '@shared/*': ['../shared/src/*'],
            '@built/*': ['../built/*']
          }
        }
      });
      write('api/dist/shared/src/s.js');
      write('built/b.js');
      write(
        'api/dist/api/src/main.js',
        'require("@shared/s"); require("@built/b");'
      );

      await resolve(undefined, 'api/tsconfig.json');

      expect(read('api/dist/api/src/main.js')).toBe(
        'require("../../shared/src/s"); require("../../../../built/b");'
      );
    });

    test('replaces the aliases of the declaration directory too', async () => {
      config({ declarationDir: './types', paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      write('types/src/a.d.ts');
      write('dist/src/main.js', 'require("@/a");');
      write(
        'types/src/main.d.ts',
        'export declare const lazy: () => Promise<typeof import("@/a")>;'
      );

      expect(await resolve()).toBe(2);

      expect(read('types/src/main.d.ts')).toBe(
        'export declare const lazy: () => Promise<typeof import("./a")>;'
      );
    });

    test('gives the relative imports their files when asked to', async () => {
      config({ paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      write('dist/src/dir/index.js');
      write('dist/src/dir/b.js', 'import "."; import ".."; import "../a";');
      write(
        'dist/src/main.js',
        [
          'import "./a";',
          'import "./dir";',
          'import "./dir/";',
          'import "@/a";',
          'import "./a.js";',
          'import "./missing";',
          'import "fastify";',
          'export * from "./dir/b";'
        ].join('\n')
      );

      await resolve({ fullPaths: true });

      expect(read('dist/src/main.js')).toBe(
        [
          'import "./a.js";',
          'import "./dir/index.js";',
          'import "./dir/index.js";',
          'import "./a.js";',
          'import "./a.js";',
          'import "./missing";',
          'import "fastify";',
          'export * from "./dir/b.js";'
        ].join('\n')
      );
      expect(read('dist/src/dir/b.js')).toBe(
        'import "./index.js"; import ".."; import "../a.js";'
      );
    });

    test('changes nothing in a project without an output', async () => {
      config({ paths: { '@/*': ['./src/*'] } });

      expect(await resolve()).toBe(0);
    });

    test('rejects a config file without an output directory', async () => {
      write('tsconfig.json', { compilerOptions: { paths: {} } });

      await expect(resolve()).rejects.toThrow(
        `compilerOptions.outDir is not set in ${path.join(projectDir, 'tsconfig.json')}`
      );
    });

    test('rejects a config file that does not exist', async () => {
      await expect(resolve()).rejects.toThrow('Unable to read the config file');
    });

    test('resolves more files than it opens at once', async () => {
      config({ paths: { '@/*': ['./src/*'] } });
      write('dist/src/a.js');
      for (let index = 0; index < 250; index++) {
        write(`dist/src/files/file-${index}.js`, 'require("@/a");');
      }

      expect(await resolve()).toBe(250);
      expect(read('dist/src/files/file-249.js')).toBe('require("../a");');
    });
  });
});
