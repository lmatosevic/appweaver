import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resourceFiles,
  writeResourceFiles
} from '../../resource/resource-files';

const all = { service: true, routes: true, policy: true };

describe('resource-files', () => {
  describe('resourceFiles', () => {
    test('creates the four files of a resource', () => {
      const files = resourceFiles('blog-post', all);

      expect(Object.keys(files)).toEqual(
        ['model.ts', 'service.ts', 'routes.ts', 'policy.ts'].map((file) =>
          path.join('src', 'resources', 'blog-post', file)
        )
      );
      const [model, service, routes] = Object.values(files);
      expect(model).toContain("name: 'BlogPost'");
      expect(service).toContain("modelName: 'BlogPost'");
      expect(routes).toContain("modelName: 'BlogPost'");
      expect(routes).toContain("roles: ['Admin']");
    });

    test('leaves the path of the routes to the framework', () => {
      // The framework serves Person under /people, which a path of its own got wrong
      const routes = Object.values(resourceFiles('person', all))[2];

      expect(routes).not.toContain('path:');
    });

    test('leaves out the parts not asked for', () => {
      const files = resourceFiles(
        'category',
        { service: false, routes: false, policy: false },
        'app'
      );

      expect(Object.keys(files)).toEqual([
        path.join('app', 'resources', 'category', 'model.ts')
      ]);
    });

    test('refuses the routes without the service they call', () => {
      expect(() =>
        resourceFiles('category', { ...all, service: false })
      ).toThrow('--no-routes');
    });

    test.each(['BlogPost', 'blog_post', 'blog--post', '1post', ''])(
      'rejects the name %j',
      (name) => {
        expect(() => resourceFiles(name, all)).toThrow('kebab-case');
      }
    );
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
