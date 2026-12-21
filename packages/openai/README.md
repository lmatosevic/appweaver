<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The OpenAI-compatible AI driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/openai" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/openai.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/openai.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/openai" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/openai.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/openai.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/openai` is the `openai` AI driver of [Appweaver](https://github.com/lmatosevic/appweaver), a module enabled
by installing it along with [`@appweaver/ai`](https://www.npmjs.com/package/@appweaver/ai). It speaks the Chat
Completions and Embeddings APIs of OpenAI with the official [`openai` SDK](https://www.npmjs.com/package/openai),
which every OpenAI-compatible server implements, so one driver reaches:

- **hosted models**: OpenAI, OpenRouter, Groq, Together, Fireworks, DeepSeek, Mistral, xAI, Gemini and Hugging Face
- **local and self-hosted models**: Ollama, LM Studio, vLLM, llama.cpp and LiteLLM
- **any other server** by its `baseUrl`

Each one is an endpoint of the `ai` config, selecting its preset.

## Installation

```sh
npm install @appweaver/ai @appweaver/openai
```

or `weaver module add ai` in a project created with `@appweaver/create`.

## Configuration

```json
{
  "config": {
    "ai": {
      "endpoints": {
        "local": { "preset": "ollama" },
        "openrouter": {
          "preset": "openrouter",
          "apiKey": "${OPENROUTER_API_KEY}"
        },
        "internal": { "baseUrl": "https://llm.example.com/v1" }
      },
      "defaultModel": "openrouter:openai/gpt-4o-mini"
    }
  }
}
```

A preset fills in the base URL and the variable of the API key of its server (`OPENAI_API_KEY`,
`OPENROUTER_API_KEY`, ...), read when the endpoint sets no `apiKey`. Each property of an endpoint is also an
environment variable (`AI_ENDPOINTS_OPENROUTER_API_KEY`).

## Usage

The models are called with `AiService` of `@appweaver/ai`, by `<endpoint>:<model>`:

```ts
import { inject } from '@appweaver/core';
import { AiService } from '@appweaver/ai';

const ai = inject(AiService);

const { text } = await ai.generate({
  model: 'local:qwen3:8b',
  prompt: 'Summarize: ...'
});
const { embeddings } = await ai.embed(['first text', 'second text'], {
  model: 'openrouter:openai/text-embedding-3-small'
});
```

## Documentation

- [AI reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/ai.md) – the endpoints, the presets, `AiService`, the tools and the drivers
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
