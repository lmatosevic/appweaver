<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Handlebars driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/handlebars" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/handlebars.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/handlebars.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/handlebars" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/handlebars.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/handlebars.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/handlebars` is the [Handlebars](https://handlebarsjs.com) template engine of
[Appweaver](https://github.com/lmatosevic/appweaver): it renders the email bodies, the HTML pages, the SMS texts and
any other text (XML, CSV, ...) from the template files of the application, translated with the locale service. It is
a module enabled by installing it, which provides the `handlebars` `TemplateEngine` provider. With `auto`, the default
of the `template.provider` config key, it is selected whenever the module is installed; without it the account emails
are sent as plain text.

## Installation

```sh
npm install @appweaver/handlebars
```

or `weaver module add templates` in a project created with `@appweaver/create`, which also creates the `templates/`
directory, with the account email templates when the project has the `mailer` module.

## Usage

The templates live in `template.path` (`./templates` by default). A file `<path>/<name>[.<locale>].<format>.hbs` is
the template `<path>/<name>.<format>`, its format deciding the escaping:

```text
templates/
├── layouts/email.html.hbs
├── emails/
│   ├── order-shipped.html.hbs
│   ├── order-shipped.subject.hbs
│   └── order-shipped.de.html.hbs   # the whole template localized for `de`
└── pages/invoice.html.hbs
```

```hbs
{{! templates/pages/invoice.html.hbs }}
<h1>{{t 'invoice.title' number=invoice.number}}</h1>
<p>{{invoice.customer.name}}</p>
```

The code uses the `TemplateEngine` contract of `@appweaver/common`, and `EmailService` and `SmsService` render the
templates of their messages themselves:

```ts
import { EmailService, inject, registerTemplateHelper } from '@appweaver/core';
import { TemplateEngine } from '@appweaver/common';

const html = await inject(TemplateEngine).render(
  'pages/invoice.html',
  { invoice },
  { locale: 'de' }
);

await inject(EmailService).sendEmail({
  to: customer.email,
  template: 'emails/order-shipped',
  data: { order },
  locale: customer.language
});

// A helper of the application, registered before the application starts
registerTemplateHelper('initials', (name: string) =>
  name
    .split(' ')
    .map((part) => part[0])
    .join('')
);
```

## Documentation

- [Templates reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/templates.md) – the template names, the layouts, the partials, the helpers and the localization
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
