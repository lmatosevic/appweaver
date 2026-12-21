<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The MCP server of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/mcp" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/mcp.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/mcp.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/mcp" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/mcp.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/mcp.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/mcp` is the [Model Context Protocol](https://modelcontextprotocol.io) server of
[Appweaver](https://github.com/lmatosevic/appweaver), a module enabled by installing it (it requires
`@appweaver/web`). AI agents (Claude, Cursor, ...) call the application at `POST /mcp`:

- **Resource tools**: the actions of a model (`find`, `query`, `aggregate`, `create`, `update`, `delete`) opted in
  with the `mcp` key of `createRoutes`
- **Custom tools**: the functions of `createMcpTool`, with a TypeBox schema of their input
- **Access**: a request is authenticated like the API (JWT, API key) and runs as that user, so the roles, the
  permissions and the resource policies apply, and `tools/list` shows only the tools the user may call
- **OAuth sign-in**: with `mcp.oauth2.enabled`, an MCP client given only the URL signs its user in by itself

Nothing is exposed unless declared, and the destructive tools (`update`, `delete`, a custom tool marked
`destructive`) also need `mcp.destructiveEnabled`.

## Installation

```sh
npm install @appweaver/mcp
```

or `weaver module add mcp` in a project created with `@appweaver/create`.

## Usage

```ts
// src/resources/post/routes.ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Post',
  defaults: { roles: ['editor'] }, // the access of the API routes, and of the tools by default
  mcp: {
    description: 'The articles of the blog.',
    actions: ['find', 'query', 'create'], // the post_find, post_query and post_create tools
    exclude: ['internalNote']
  }
});
```

```ts
import { createMcpTool } from '@appweaver/mcp';
import { Type } from 'typebox';

export const refundOrder = createMcpTool({
  name: 'refundOrder',
  description: 'Refunds a paid order',
  input: Type.Object({ orderId: Type.Integer(), reason: Type.String() }),
  roles: ['support'],
  destructive: true,
  handler: ({ orderId, reason }, { user }) => refunds.refund(orderId, reason)
});
```

An agent then connects to the endpoint, i.e. Claude Code with an API key of the user:

```sh
claude mcp add --transport http my-api http://localhost:5000/mcp --header "X-Api-Key: <key>"
```

`weaver routes` prints the MCP tools of every model with their access, and a test calls them with `createMcpClient`
of `@appweaver/testing`.

## Documentation

- [MCP reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/mcp.md) – the endpoint, the OAuth sign-in, the resource tools, the custom tools and the destructive opt-in
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
