import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as skill from '@appweaver/skill';
import {
  checkEnvFile,
  checkGeneratedFiles,
  checkPackages,
  checkRuntime,
  checkSkill,
  checkTsconfig,
  formatCheckResults
} from '../../doctor/doctor-checks';

describe('doctor-checks', () => {
  let dir: string;

  const write = (file: string, content: string, mtime?: Date) => {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    if (mtime) {
      fs.utimesSync(full, mtime, mtime);
    }
  };

  const installed = (pkg: string, version: string) =>
    write(
      `node_modules/${pkg}/package.json`,
      JSON.stringify({ name: pkg, version })
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-doctor-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('checkRuntime', () => {
    test.each([
      ['24.7.0', 'pass'],
      ['25.0.1', 'pass'],
      ['24.6.9', 'fail'],
      ['22.23.5', 'fail']
    ])('checks Node %s', (version, status) => {
      expect(checkRuntime(version).status).toBe(status);
    });

    test('passes on Bun whatever Node version it reports', () => {
      expect(checkRuntime('22.0.0', '1.4.4')).toEqual({
        name: 'runtime',
        status: 'pass',
        message: 'Bun 1.4.4'
      });
    });
  });

  describe('checkPackages', () => {
    test('fails without a package.json', () => {
      expect(checkPackages(dir).status).toBe('fail');
    });

    test('passes with the packages at one version', () => {
      write(
        'package.json',
        JSON.stringify({
          dependencies: { '@appweaver/core': '^3.0.0', other: '1.0.0' },
          devDependencies: { '@appweaver/cli': '^3.0.0' }
        })
      );
      installed('@appweaver/core', '3.0.0');
      installed('@appweaver/cli', '3.0.0');

      expect(checkPackages(dir)).toEqual({
        name: 'packages',
        status: 'pass',
        message: '2 @appweaver packages at 3.0.0'
      });
    });

    test('warns of the packages at different versions', () => {
      write(
        'package.json',
        JSON.stringify({
          dependencies: {
            '@appweaver/core': '^3.0.0',
            '@appweaver/web': '^3.0.0'
          }
        })
      );
      installed('@appweaver/core', '3.0.0');
      installed('@appweaver/web', '3.1.0');

      const result = checkPackages(dir);
      expect(result.status).toBe('warn');
      expect(result.message).toContain('3.1.0 (@appweaver/web)');
      expect(result.hint).toContain('weaver upgrade');
    });

    test('fails on a package not installed', () => {
      write(
        'package.json',
        JSON.stringify({ dependencies: { '@appweaver/core': '^3.0.0' } })
      );

      expect(checkPackages(dir)).toMatchObject({
        status: 'fail',
        message: 'Not installed: @appweaver/core'
      });
    });

    test('warns of a package the framework replaced', () => {
      write(
        'package.json',
        JSON.stringify({
          dependencies: {
            '@appweaver/core': '^3.0.0',
            '@sinclair/typebox': '0.34.49'
          }
        })
      );
      installed('@appweaver/core', '3.0.0');

      const result = checkPackages(dir);
      expect(result.status).toBe('warn');
      expect(result.message).toBe(
        'Replaced packages: @sinclair/typebox by typebox'
      );
      expect(result.hint).toContain('Install typebox');
    });

    test('passes a project without the packages', () => {
      write('package.json', JSON.stringify({}));
      expect(checkPackages(dir).message).toBe(
        'No @appweaver packages declared'
      );
    });
  });

  describe('checkTsconfig', () => {
    test.each([
      ['{ "compilerOptions": { "types": ["node"] } }', 'pass', 'current'],
      ['{ "compilerOptions": {} }', 'warn', 'tsconfig.json has no types'],
      [
        '{ "compilerOptions": { "baseUrl": "./" } }',
        'fail',
        'tsconfig.json has the deprecated baseUrl and no types'
      ]
    ])('checks %s', async (content, status, message) => {
      write('tsconfig.json', content);

      const result = await checkTsconfig(dir);
      expect(result.status).toBe(status);
      expect(result.message).toContain(message);
    });
  });

  describe('checkEnvFile', () => {
    test('warns of a .env.example without a .env', () => {
      write('.env.example', 'A=1');
      expect(checkEnvFile(dir).status).toBe('warn');

      write('.env', 'A=1');
      expect(checkEnvFile(dir)).toMatchObject({
        status: 'pass',
        message: '.env present'
      });
    });

    test('passes a project without a .env.example', () => {
      expect(checkEnvFile(dir).message).toBe('No .env.example');
    });
  });

  describe('checkGeneratedFiles', () => {
    const paths = {
      modelPattern: 'src/resources/*/model.ts',
      typesPath: 'src/types/generated.ts',
      schemaPath: 'database/schema.prisma'
    };

    test('fails on a missing generated file', async () => {
      write('src/types/generated.ts', '');

      await expect(checkGeneratedFiles(paths, dir)).resolves.toMatchObject({
        status: 'fail',
        message: 'Missing: database/schema.prisma'
      });
    });

    test('warns of a generated file older than a model', async () => {
      write('src/types/generated.ts', '', new Date(1_000_000));
      write('database/schema.prisma', '', new Date(3_000_000));
      write('src/resources/post/model.ts', '', new Date(2_000_000));

      await expect(checkGeneratedFiles(paths, dir)).resolves.toMatchObject({
        status: 'warn',
        message: 'Older than a model file: src/types/generated.ts',
        hint: 'Run weaver generate'
      });
    });

    test('passes generated files newer than the models', async () => {
      write('src/resources/post/model.ts', '', new Date(1_000_000));
      write('src/types/generated.ts', '', new Date(2_000_000));
      write('database/schema.prisma', '', new Date(2_000_000));

      await expect(checkGeneratedFiles(paths, dir)).resolves.toMatchObject({
        status: 'pass'
      });
    });
  });

  describe('checkSkill', () => {
    test('passes a project without an agent skill directory', () => {
      expect(checkSkill(dir, skill).message).toBe('No agent skill directory');
      expect(checkSkill(dir).message).toBe('No agent skill directory');
    });

    test('compares every skill file of every agent directory with the package', () => {
      skill.syncSkill(dir, ['.claude', '.kiro', '.opencode']);
      write('.kiro/skills/appweaver/GUIDELINES.md', 'v2');
      write('.opencode/skills/appweaver/references/removed.md', 'v2');

      expect(checkSkill(dir, skill)).toMatchObject({
        status: 'warn',
        message:
          'Skill files differing from @appweaver/skill: .kiro (GUIDELINES.md); .opencode (references/removed.md)',
        hint: 'Run weaver skill sync'
      });

      skill.syncSkill(dir);
      expect(checkSkill(dir, skill)).toMatchObject({
        status: 'pass',
        message: 'Skill files up to date in .claude, .kiro, .opencode'
      });
    });

    test('lists the first differing files of an agent directory', () => {
      write('.pi/skills/appweaver/SKILL.md', 'v2');

      expect(checkSkill(dir, skill).message).toMatch(
        /^Skill files differing from @appweaver\/skill: \.pi \(.+, \d+ more\)$/
      );
    });

    test('warns of skill files without the package', () => {
      write('.pi/skills/appweaver/SKILL.md', 'v2');
      write('.claude/skills/appweaver/SKILL.md', 'v2');

      expect(checkSkill(dir)).toMatchObject({
        status: 'warn',
        message:
          'Skill files in .claude, .pi without the @appweaver/skill package',
        hint: expect.stringContaining('@appweaver/skill')
      });
    });
  });

  describe('formatCheckResults', () => {
    test('prints the hint of a failed or warned check under it', () => {
      expect(
        formatCheckResults([
          { name: 'env', status: 'pass', message: 'ok', hint: 'unused' },
          { name: 'packages', status: 'fail', message: 'bad', hint: 'fix' },
          { name: 'skill', status: 'warn', message: 'old' }
        ])
      ).toEqual([
        'ok    env       ok',
        'FAIL  packages  bad',
        '                -> fix',
        'warn  skill     old'
      ]);
    });
  });
});
