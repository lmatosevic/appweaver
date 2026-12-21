<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The AI module of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/ai" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/ai.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/ai.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/ai" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/ai.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/ai.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/ai` is the AI module of [Appweaver](https://github.com/lmatosevic/appweaver), enabled by installing it:
`AiService` calls the models (LLMs) of the endpoints of the `ai` config.

- **Calls**: a whole response, a stream, an object matching a TypeBox schema, a classification or embeddings,
  directly or through the `ai` queue
- **Tools**: the functions of `createAiTool` the model calls, run as the user of the call until the model answers
- **Models by name**: references (`local:qwen3:8b`) or your own aliases (`fast`, `smart`), so every environment picks
  its own: a local Ollama while developing, the built-in `mock` model in the tests, OpenRouter or OpenAI in production
- **Drivers**: modules of their own, every installed one usable at once.
  [`@appweaver/openai`](https://www.npmjs.com/package/@appweaver/openai) reaches OpenAI and every OpenAI-compatible
  server

## Installation

```sh
npm install @appweaver/ai @appweaver/openai
```

or `weaver module add ai` in a project created with `@appweaver/create`, which configures a local Ollama endpoint and
the `mock` model of the `test` environment.

## Configuration

```json
{
  "config": {
    "ai": {
      "endpoints": {
        "local": { "preset": "ollama" },
        "openrouter": { "preset": "openrouter", "apiKey": "${OPENROUTER_API_KEY}" }
      },
      "defaultModel": "openrouter:openai/gpt-4o-mini",
      "aliases": { "fast": "openrouter:openai/gpt-4o-mini" }
    }
  },
  "environments": {
    "dev": {
      "ai": {
        "defaultModel": "local:qwen3:8b",
        "aliases": { "fast": "local:qwen3:8b" }
      }
    },
    "test": {
      "ai": { "defaultModel": "mock:echo", "aliases": { "fast": "mock:echo" } }
    }
  }
}
```

An endpoint is a server you name, its `preset` filling in the driver, the base URL and the variable of its API key. A
model is referenced as `<endpoint>:<model>`, and a call naming no model uses `ai.defaultModel`.

## Usage

```ts
import { inject } from '@appweaver/core';
import { AiService, createAiTool } from '@appweaver/ai';
import { Type } from 'typebox';

const ai = inject(AiService);

const { text } = await ai.generate({
  model: 'fast',
  system: 'Summarize in one sentence.',
  prompt: ticket.body
});

for await (const delta of ai.stream({ prompt: question })) {
  process.stdout.write(delta);
}

// An object matching a schema, and a classification
const { object } = await ai.generateObject({
  prompt: ticket.body,
  schema: Type.Object({ urgent: Type.Boolean(), summary: Type.String() })
});
const label = await ai.classify(ticket.body, ['bug', 'billing', 'question']);

// A tool the model calls
const getOrder = createAiTool({
  name: 'getOrder',
  description: 'The status of an order of the current user',
  parameters: Type.Object({ orderId: Type.Integer() }),
  execute: ({ orderId }) => inject(OrderService).findOne({ id: orderId })
});
await ai.generate({ prompt: 'Where is my order 42?', tools: [getOrder] });
```

## Documentation

- [AI reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/ai.md) – the endpoints, the presets, `AiService`, the tools and the drivers
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
