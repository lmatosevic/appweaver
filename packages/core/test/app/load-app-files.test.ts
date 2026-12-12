import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAppFiles } from '../../app/load-app-files';

declare global {
  var loadedAppFiles: string[] | undefined;
}

describe('load-app-files', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-files-'));
    globalThis.loadedAppFiles = [];
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete globalThis.loadedAppFiles;
  });

  describe('loadAppFiles', () => {
    test('loads the files of one or two lines, skipping only the blank ones', async () => {
      const write = (name: string, content: string) =>
        fs.writeFileSync(path.join(dir, name), content);
      write('a-one-line.js', "globalThis.loadedAppFiles.push('one');");
      write(
        'b-two-lines.js',
        "const name = 'two';\nglobalThis.loadedAppFiles.push(name);\n"
      );
      write(
        'c-three-lines.js',
        "const name = 'three';\n\nglobalThis.loadedAppFiles.push(name);\n"
      );
      write('d-blank.js', '\n  \n');

      await loadAppFiles(dir, '*.js');

      expect(globalThis.loadedAppFiles).toEqual(['one', 'two', 'three']);
    });

    test('fails with the error of a file that cannot be imported', async () => {
      fs.writeFileSync(path.join(dir, 'broken.js'), "throw new Error('boom');");

      await expect(loadAppFiles(dir, '*.js')).rejects.toThrow('boom');
    });
  });
});
