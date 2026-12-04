// fkill is ESM only
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { upgradeCommand } from '../../upgrade/upgrade-command';

const rootPackage = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../../../package.json'), 'utf8')
);

describe('upgrade-command', () => {
  describe('upgradeCommand', () => {
    test('names the tooling packages --tooling upgrades', () => {
      const program = new Command();
      upgradeCommand(program);
      const description = program.commands[0].options.find(
        (option) => option.long === '--tooling'
      )!.description;
      const named = /\(i\.e\. ([^)]+)\)/.exec(description)![1].split(', ');

      expect(named.sort()).toEqual(
        Object.keys(rootPackage.scaffoldDependencies.tooling).sort()
      );
    });
  });
});
