import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { resourceCommand } from '../../resource';

describe('resource-command', () => {
  let dir: string;
  let logs: string[];
  let errors: string[];

  const run = (...args: string[]) => {
    const program = new Command('weaver');
    resourceCommand(program);
    return program.parseAsync(['resource', 'new', ...args], { from: 'user' });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-resource-'));
    jest.spyOn(process, 'cwd').mockReturnValue(dir);
    logs = [];
    errors = [];
    jest.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    jest.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const exists = (file: string) =>
    fs.existsSync(path.join(dir, 'src/resources/blog-post', file));

  test('creates the model and the routes, naming the next commands', async () => {
    await run('blog-post');

    expect(exists('model.ts')).toBe(true);
    expect(exists('routes.ts')).toBe(true);
    expect(exists('service.ts')).toBe(false);
    expect(logs[0]).toBe('Created:');
    expect(logs.at(-1)).toBe(
      '\nNext: weaver generate, then weaver migration new add_blog_post'
    );
  });

  test('adds the service and the policy without the routes', async () => {
    await run('blog-post', '--service', '--policy', '--no-routes');

    expect(exists('service.ts')).toBe(true);
    expect(exists('policy.ts')).toBe(true);
    expect(exists('routes.ts')).toBe(false);
  });

  test('prints the files of a dry run without writing them', async () => {
    await run('blog-post', '--dry-run');

    expect(logs[0]).toBe('Files that would be created:');
    expect(exists('model.ts')).toBe(false);
  });

  test('exits with 1 on an invalid name or existing files', async () => {
    await expect(run('BlogPost')).rejects.toThrow('process.exit(1)');
    expect(errors[0]).toContain('kebab-case');

    await run('blog-post');
    await expect(run('blog-post')).rejects.toThrow('process.exit(1)');
    expect(errors[1]).toContain('exist already');
  });
});
