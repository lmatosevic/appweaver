import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { parseJsonc, readTsconfigLayout } from '../../utils/tsconfig-util';

describe('tsconfig-util', () => {
  describe('parseJsonc', () => {
    test('parses plain JSON', () => {
      expect(parseJsonc('{"a":[1,"b",null,true],"c":{"d":1.5}}')).toEqual({
        a: [1, 'b', null, true],
        c: { d: 1.5 }
      });
    });

    test('leaves out the line and the block comments', () => {
      const text = [
        '// the options',
        '{',
        '  "a": 1, // the first',
        '  /* the',
        '     second */ "b": 2',
        '}',
        '// the end'
      ].join('\n');

      expect(parseJsonc(text)).toEqual({ a: 1, b: 2 });
    });

    test('leaves out the trailing commas', () => {
      expect(parseJsonc('{ "a": [1, 2, ], "b": { "c": 1, }, }')).toEqual({
        a: [1, 2],
        b: { c: 1 }
      });
      expect(parseJsonc('{ "a": [1, /* none */ ], }')).toEqual({ a: [1] });
    });

    test('keeps what a string holds', () => {
      const text =
        '{ "url": "http://host/*path*/", "note": "a, ] and }", "quote": "say \\"hi\\" // now", "slash": "\\\\" }';

      expect(parseJsonc(text)).toEqual({
        url: 'http://host/*path*/',
        note: 'a, ] and }',
        quote: 'say "hi" // now',
        slash: '\\'
      });
    });

    test('reads a file starting with a byte order mark', () => {
      expect(parseJsonc('\uFEFF{ "a": 1 }')).toEqual({ a: 1 });
    });

    test('reads a comment the file ends in', () => {
      expect(parseJsonc('{ "a": 1 } // done')).toEqual({ a: 1 });
      expect(parseJsonc('{ "a": 1 } /* open')).toEqual({ a: 1 });
    });

    test.each(['', '{ "a": }', '{ "a": 1,, }', '{ "a": "open }'])(
      'rejects the invalid JSON %j',
      (text) => {
        expect(() => parseJsonc(text)).toThrow(SyntaxError);
      }
    );
  });

  describe('readTsconfigLayout', () => {
    let projectDir: string;

    const write = (file: string, content: unknown) => {
      const filePath = path.join(projectDir, file);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(
        filePath,
        typeof content === 'string' ? content : JSON.stringify(content)
      );
    };

    const inProject = (...segments: string[]) =>
      path.join(projectDir, ...segments);

    // What the compiler itself reads from the config file
    const compilerLayout = (file: string) => {
      const configPath = inProject(file);
      const { options } = ts.parseJsonConfigFileContent(
        ts.readConfigFile(configPath, ts.sys.readFile).config,
        ts.sys,
        path.dirname(configPath)
      );
      const directory = (value?: string) => value && path.normalize(value);
      return {
        outDir: directory(options.outDir),
        rootDir: directory(options.rootDir),
        declarationDir: directory(options.declarationDir),
        baseUrl: directory(options.baseUrl),
        paths: options.paths ?? {},
        pathsBaseDir: directory(
          options.baseUrl ?? (options.pathsBasePath as string | undefined)
        )
      };
    };

    const expectCompilerLayout = (file: string) => {
      const layout = readTsconfigLayout(inProject(file));
      const expected = compilerLayout(file);

      expect({
        outDir: layout.outDir,
        rootDir: layout.rootDirSet ? layout.rootDir : undefined,
        declarationDir: layout.declarationDir,
        baseUrl: layout.baseUrl,
        paths: layout.paths,
        pathsBaseDir: Object.keys(layout.paths).length
          ? layout.pathsBaseDir
          : undefined
      }).toEqual({
        ...expected,
        pathsBaseDir: Object.keys(expected.paths).length
          ? expected.pathsBaseDir
          : undefined
      });
      return layout;
    };

    beforeEach(() => {
      projectDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-tsconfig-'))
      );
    });

    afterEach(() => {
      fs.rmSync(projectDir, { recursive: true, force: true });
    });

    test('reads the directories and the aliases of a config file', () => {
      write('tsconfig.json', {
        compilerOptions: {
          rootDir: './',
          outDir: './dist',
          declarationDir: 'types',
          paths: { '@/*': ['./src/*'], '@db/*': ['./database/*'] }
        }
      });

      expect(expectCompilerLayout('tsconfig.json')).toEqual({
        configDir: projectDir,
        rootDir: projectDir,
        rootDirSet: true,
        paths: { '@/*': ['./src/*'], '@db/*': ['./database/*'] },
        pathsBaseDir: projectDir,
        outDir: inProject('dist'),
        declarationDir: inProject('types'),
        baseUrl: undefined
      });
    });

    test('reads a config file without compiler options', () => {
      write('tsconfig.json', '{}');

      expect(readTsconfigLayout(inProject('tsconfig.json'))).toEqual({
        configDir: projectDir,
        rootDir: projectDir,
        rootDirSet: false,
        paths: {},
        pathsBaseDir: projectDir,
        outDir: undefined,
        declarationDir: undefined,
        baseUrl: undefined
      });
    });

    test('reads a config file relative to the working directory', () => {
      write('tsconfig.json', { compilerOptions: { outDir: 'dist' } });
      const configFile = path.relative(
        process.cwd(),
        inProject('tsconfig.json')
      );

      expect(readTsconfigLayout(configFile).outDir).toBe(inProject('dist'));
    });

    test('reads a config file holding no options', () => {
      write('tsconfig.json', 'null');
      write('tsconfig.options.json', { compilerOptions: { outDir: 5 } });

      expect(
        readTsconfigLayout(inProject('tsconfig.json')).outDir
      ).toBeUndefined();
      expect(
        readTsconfigLayout(inProject('tsconfig.options.json')).outDir
      ).toBeUndefined();
    });

    test('reads the aliases from the base directory when one is set', () => {
      write('tsconfig.json', {
        compilerOptions: {
          baseUrl: './src',
          ignoreDeprecations: '6.0',
          paths: { '@utils/*': ['utils/*'] }
        }
      });

      const layout = expectCompilerLayout('tsconfig.json');

      expect(layout.baseUrl).toBe(inProject('src'));
      expect(layout.pathsBaseDir).toBe(inProject('src'));
    });

    test('reads the options of the config files it extends', () => {
      write(
        'config/base.json',
        `{
          // shared by every project
          "compilerOptions": {
            "rootDir": "..",
            "outDir": "../build",
            "paths": { "@/*": ["../src/*"], },
          },
        }`
      );
      write('tsconfig.json', {
        extends: './config/base',
        compilerOptions: { outDir: 'dist' }
      });
      write('tsconfig.build.json', {
        extends: './tsconfig.json',
        exclude: ['test']
      });

      const layout = expectCompilerLayout('tsconfig.build.json');

      expect(layout).toMatchObject({
        rootDir: projectDir,
        rootDirSet: true,
        outDir: inProject('dist'),
        paths: { '@/*': ['../src/*'] },
        pathsBaseDir: inProject('config')
      });
    });

    test('reads the aliases of the last config file setting them', () => {
      write('one.json', {
        compilerOptions: { paths: { '@one/*': ['./one/*'] }, outDir: 'one' }
      });
      write('nested/two.json', {
        compilerOptions: { paths: { '@two/*': ['./two/*'] }, outDir: 'two' }
      });
      write('tsconfig.json', { extends: ['./one.json', './nested/two.json'] });
      write('tsconfig.own.json', {
        extends: ['./one.json', './nested/two.json'],
        compilerOptions: { paths: { '@own/*': ['./own/*'] } }
      });

      expect(expectCompilerLayout('tsconfig.json')).toMatchObject({
        paths: { '@two/*': ['./two/*'] },
        pathsBaseDir: inProject('nested'),
        outDir: inProject('nested', 'two')
      });
      expect(expectCompilerLayout('tsconfig.own.json')).toMatchObject({
        paths: { '@own/*': ['./own/*'] },
        pathsBaseDir: projectDir
      });
    });

    test('reads the directory of the project in an extended config file', () => {
      write('config/base.json', {
        compilerOptions: {
          rootDir: '${configDir}',
          outDir: '${configDir}/dist',
          paths: { '@/*': ['${configDir}/src/*'] }
        }
      });
      write('app/tsconfig.json', { extends: '../config/base.json' });

      const layout = expectCompilerLayout('app/tsconfig.json');

      expect(layout).toMatchObject({
        rootDir: inProject('app'),
        outDir: inProject('app', 'dist'),
        // With forward slashes on every platform, as the compiler writes it
        paths: {
          '@/*': [`${inProject('app').split(path.sep).join('/')}/src/*`]
        }
      });
    });

    test('reads the config file of a package', () => {
      write('node_modules/shared-config/tsconfig.json', {
        compilerOptions: { outDir: 'main' }
      });
      write('node_modules/shared-config/strict.json', {
        compilerOptions: { outDir: 'strict' }
      });
      write('node_modules/shared-config/package.json', {
        name: 'shared-config',
        version: '1.0.0'
      });
      write('tsconfig.json', { extends: 'shared-config' });
      write('tsconfig.strict.json', { extends: 'shared-config/strict' });
      write('tsconfig.file.json', { extends: 'shared-config/strict.json' });

      const packageDir = inProject('node_modules', 'shared-config');
      expect(expectCompilerLayout('tsconfig.json').outDir).toBe(
        path.join(packageDir, 'main')
      );
      expect(expectCompilerLayout('tsconfig.strict.json').outDir).toBe(
        path.join(packageDir, 'strict')
      );
      expect(expectCompilerLayout('tsconfig.file.json').outDir).toBe(
        path.join(packageDir, 'strict')
      );
    });

    test('reads a config file a package exports', () => {
      write('node_modules/exported-config/configs/base.json', {
        compilerOptions: { outDir: 'exported' }
      });
      write('node_modules/exported-config/package.json', {
        name: 'exported-config',
        version: '1.0.0',
        exports: { './base': './configs/base.json' }
      });
      write('tsconfig.json', { extends: 'exported-config/base' });

      expect(expectCompilerLayout('tsconfig.json').outDir).toBe(
        inProject('node_modules', 'exported-config', 'configs', 'exported')
      );
    });

    test('rejects a config file that does not exist', () => {
      expect(() => readTsconfigLayout(inProject('none.json'))).toThrow(
        `Unable to read the config file ${inProject('none.json')}`
      );
    });

    test('rejects a config file that is not valid', () => {
      write('tsconfig.json', '{ "compilerOptions": ');

      expect(() => readTsconfigLayout(inProject('tsconfig.json'))).toThrow(
        `Unable to read the config file ${inProject('tsconfig.json')}`
      );
    });

    test('rejects an extended config file that does not exist', () => {
      write('tsconfig.json', { extends: './none' });
      write('tsconfig.package.json', { extends: 'no-such-config' });

      expect(() => readTsconfigLayout(inProject('tsconfig.json'))).toThrow(
        `Unable to read the config file ${inProject('none.json')}`
      );
      expect(() =>
        readTsconfigLayout(inProject('tsconfig.package.json'))
      ).toThrow(
        `Unable to find the config file no-such-config extended by ${inProject('tsconfig.package.json')}`
      );
    });

    test('rejects the config files extending each other', () => {
      write('one.json', { extends: './two.json' });
      write('two.json', { extends: './one.json' });

      expect(() => readTsconfigLayout(inProject('one.json'))).toThrow(
        `Circular extends of the config file ${inProject('one.json')}`
      );
    });
  });
});
