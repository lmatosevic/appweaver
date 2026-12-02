import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pluralize,
  resourceFiles,
  writeResourceFiles
} from '../../resource/resource-files';

const all = { routes: true, service: true, policy: true };

describe('resource-files', () => {
  describe('resourceFiles', () => {
    test('creates the model and the routes by default', () => {
      const files = resourceFiles('blog-post', {
        routes: true,
        service: false,
        policy: false
      });

      expect(Object.keys(files)).toEqual([
        path.join('src', 'resources', 'blog-post', 'model.ts'),
        path.join('src', 'resources', 'blog-post', 'routes.ts')
      ]);
      const [model, routes] = Object.values(files);
      expect(model).toContain("name: 'BlogPost'");
      expect(routes).toContain("modelName: 'BlogPost'");
      expect(routes).toContain("path: '/blog-posts'");
      expect(routes).toContain("roles: ['Admin']");
    });

    test('adds the service and the policy, and leaves the routes out', () => {
      const files = resourceFiles(
        'category',
        { routes: false, service: true, policy: true },
        'app'
      );

      expect(Object.keys(files)).toEqual([
        path.join('app', 'resources', 'category', 'model.ts'),
        path.join('app', 'resources', 'category', 'service.ts'),
        path.join('app', 'resources', 'category', 'policy.ts')
      ]);
      expect(Object.values(files).join('\n')).toContain(
        "modelName: 'Category'"
      );
    });

    test.each(['BlogPost', 'blog_post', 'blog--post', '1post', ''])(
      'rejects the name %j',
      (name) => {
        expect(() => resourceFiles(name, all)).toThrow('kebab-case');
      }
    );
  });

  describe('pluralize', () => {
    test.each([
      ['post', 'posts'],
      ['category', 'categories'],
      ['day', 'days'],
      ['box', 'boxes'],
      ['address', 'addresses'],
      ['search-match', 'search-matches'],
      ['wish', 'wishes']
    ])('pluralizes %s as %s', (name, plural) => {
      expect(pluralize(name)).toBe(plural);
    });
  });

  describe('writeResourceFiles', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-resource-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('writes the files, then refuses to overwrite them', () => {
      const files = resourceFiles('product', all);

      writeResourceFiles(dir, files);
      expect(
        fs.readFileSync(
          path.join(dir, 'src/resources/product/model.ts'),
          'utf8'
        )
      ).toContain("name: 'Product'");

      expect(() => writeResourceFiles(dir, files)).toThrow(
        'Resource files exist already'
      );
    });
  });
});
