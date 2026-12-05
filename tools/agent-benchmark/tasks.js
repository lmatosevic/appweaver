// The fixed tasks of the agent benchmark (V3-DOC-04 of PLAN-v3.md), each run in a fresh scaffolded project, its prompt
// given to the agent as is, then checked by the commands of `check` (each must exit with 0).
const path = require('path');

/** The command of a check of `checks.js`, run in the project. */
const check = (name) => `node ${JSON.stringify(path.join(__dirname, 'checks.js'))} ${name}`;

module.exports = [
  {
    name: 'model-relations-routes',
    prompt:
      'Add a Book resource with a title (required, 1 to 200 characters), an optional ISBN (unique) and a published ' +
      'date, and an Author resource with a name; a book has one author and an author many books. Expose the CRUD ' +
      'routes of both, readable by anyone and writable by the Admin role. Generate the types and the migration.',
    check: ['npx weaver generate', 'npx tsc --noEmit', 'npx weaver routes --json']
  },
  {
    name: 'view',
    prompt:
      'The Book resource exists. Add a public view of it that hides the ISBN, used by the anonymous reads of its ' +
      'routes, while the Admin role keeps every field.',
    setup: 'model-relations-routes',
    check: ['npx weaver generate', 'npx tsc --noEmit']
  },
  {
    name: 'role-policy',
    prompt:
      'Add an Editor role. Editors can create books and update the books they created, but not delete them; the ' +
      'other users only read the books. Seed the role.',
    setup: 'model-relations-routes',
    check: ['npx weaver generate', 'npx tsc --noEmit', 'npx weaver seed --dry-run']
  },
  {
    name: 'maintenance-job',
    prompt:
      'Add a maintenance job deleting the books not published within 30 days of their creation, once a day, ' +
      'runnable by hand with weaver run.',
    setup: 'model-relations-routes',
    check: ['npx tsc --noEmit', check('maintenance-job')]
  },
  {
    name: 'realtime-channel',
    prompt:
      'Add the realtime module and a channel "book-news" every signed-in user can subscribe to, on which the ' +
      'application publishes a message whenever a book is created.',
    setup: 'model-relations-routes',
    check: ['npx tsc --noEmit']
  },
  {
    name: 'mcp-tool',
    prompt:
      'Add the MCP module, expose the query and find actions of the Book resource to the AI agents, and add a tool ' +
      '"count_books_by_author" returning the number of books of an author.',
    setup: 'model-relations-routes',
    check: ['npx tsc --noEmit', 'npx weaver routes --json']
  }
];
