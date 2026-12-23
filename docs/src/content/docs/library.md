---
title: "Use it from code"
order: 11
---
# Use it from code

The command line, the terminal interface and the browser interface call the same operations, and your TypeScript can call them too. You need [Bun](https://bun.sh) and a clone of the repository.

No package is on npm. `bun add github:NSXBet/tasks` installs the repository, but only `tasks/domain` and `tasks/git` work that way: the others import packages that exist only inside the clone. So put your script in the clone, or import by path.

## Issues and dependencies

`createSurface` opens the tracker of a folder. Create it first with `tk init`.

```ts
import { createSurface } from "./packages/surface/src/index.ts";

const tasks = await createSurface({ root: process.argv[2]! });
const table = await tasks.create({ title: "Add the orders table" });
if (!table.ok) throw new Error(table.error.message);
await tasks.create({ title: "Write the orders API", deps: [table.value.id] });

const ready = await tasks.ready();
if (ready.ok) for (const issue of ready.value) console.log(issue.id, issue.title);
await tasks.store.close();
```

An operation does not throw when it fails. It returns `{ ok: true, value }` or `{ ok: false, error }`, so check `ok` first.

`tasks.ready()` reads up to 100,000 issues, where `tk ready` reads 1,000. See [Dependencies](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/cli.md#dependencies).

## One storage

An adapter gives you the storage without the operations above it. Every write and read happens inside a transaction:

```ts
import { SqliteAdapter } from "./packages/sqlite/src/index.ts";

const store = new SqliteAdapter({ filename: "tasks.db" });
const migrated = await store.migrate();
if (!migrated.ok) throw new Error(migrated.error.message);

const issues = await store.withinTransaction((issues) => issues.list({ limit: 10 }));
console.log(issues);
await store.close();
```

| Adapter           | Create it with                                                   | From                             |
| ----------------- | ---------------------------------------------------------------- | -------------------------------- |
| `FileAdapter`     | `{ dir }`                                                        | `packages/file/src/index.ts`     |
| `SqliteAdapter`   | `{ filename }`                                                   | `packages/sqlite/src/index.ts`   |
| `PostgresAdapter` | `{ connectionString }`, or your own `{ pool }` or `{ client }`   | `packages/postgres/src/index.ts` |

You close a `pool` or a `client` that you created. `FileAdapter` has a lock but no rollback: a write that fails halfway is not undone.

To add a storage, implement the ports of `packages/application`. [Architecture](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/architecture.md) shows how the layers meet.

## From another process

The daemon answers the same operations over a Unix socket. [RPC API](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/rpc.md) has the protocol and the list of verbs.
