import type { Config } from 'jest';

/**
 * The Jest preset of an Appweaver project on Node, `"preset": "@appweaver/tooling"`: SWC compiles the TypeScript, and
 * the results are reported in the JUnit format of `reports/junit.xml` too. The transformer and the reporter are
 * resolved from this package, wherever the package manager placed them. TypeBox and `content-disposition` ship ES
 * modules only, so SWC compiles them to CommonJS too, wherever they are installed: only the package of the last
 * `node_modules` of a path is checked, so a copy nested under another package (`node_modules/x/node_modules/typebox`,
 * the `.pnpm` store) is compiled too. The decorators are the standard ones TypeScript builds without
 * `experimentalDecorators`. The end-to-end tests of `test/e2e` are left out: their config sets
 * `testPathIgnorePatterns` to `["/node_modules/", "/dist/"]`.
 */
const preset: Config = {
  moduleFileExtensions: ['js', 'mjs', 'json', 'ts'],
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '/test/e2e/'],
  transform: {
    '^.+\\.(t|m?j)s$': [
      require.resolve('@swc/jest'),
      {
        jsc: {
          parser: {
            syntax: 'typescript',
            dynamicImport: true,
            decorators: true
          },
          // The standard decorators TypeScript compiles without experimentalDecorators
          transform: { decoratorVersion: '2022-03' },
          target: 'es2024'
        },
        module: { type: 'commonjs' },
        sourceMaps: 'inline'
      }
    ]
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(?:content-disposition|cookie|@fastify/cookie|typebox)/)(?!.*/node_modules/)'
  ],
  reporters: [
    'default',
    [
      require.resolve('jest-junit'),
      { outputDirectory: './reports', outputName: 'junit.xml' }
    ]
  ],
  coverageReporters: ['cobertura', 'text'],
  coverageDirectory: './reports'
};

export = preset;
