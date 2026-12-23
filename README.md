<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-hero-dark.svg">
  <img src=".github/assets/banner-hero-light.svg" alt="tasks: an issue tracker that knows what you can start now. Issues depend on issues. They live in files in your repository, or in a database. In TypeScript on Bun, with files, SQLite or PostgreSQL, for macOS and Linux." width="100%">
</picture>

<p align="center">
  <a href="#install"><b>Install</b></a>&nbsp;·&nbsp;
  <a href="#quick-start"><b>Quick start</b></a>&nbsp;·&nbsp;
  <a href="#what-is-ready"><b>What is ready</b></a>&nbsp;·&nbsp;
  <a href="#where-the-data-lives">Where the data lives</a>&nbsp;·&nbsp;
  <a href="#what-else-it-does">What else it does</a>&nbsp;·&nbsp;
  <a href="#development">Development</a>&nbsp;·&nbsp;
  <a href="#license">License</a>
</p>

# tasks

`tk` is an issue tracker for the command line. The issues live in a `.tasks/` folder of your project, or in a database, and the dependencies between them decide what you can start now. It is written in TypeScript on Bun, and inspired by [beads](https://github.com/steveyegge/beads).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-install-dark.svg">
  <img src=".github/assets/section-install-light.svg" alt="Install: tasks / Homebrew, script or source" width="100%">
</picture>

## Install

`tk` runs on macOS and Linux, on arm64 and x64.

| With     | Command                                                                              |
| -------- | ------------------------------------------------------------------------------------ |
| Homebrew | `brew install nsxbet/tap/tasks`                                                      |
| Script   | `curl -fsSL https://raw.githubusercontent.com/NSXBet/tasks/main/install.sh \| sh`    |
| Source   | Clone the repository and run it with [Bun](https://bun.sh) 1.3 or newer, as below    |

The script checks the SHA-256 of the binary and puts it in `~/.local/bin/tk`. Set `TK_BIN_DIR` to choose another folder.

```sh
git clone https://github.com/NSXBet/tasks.git
cd tasks
bun install
alias tk="bun $PWD/packages/cli/src/tk.ts"
```

Choose the source when you need one of these:

- **The interfaces.** The binary has the command line only. `tk tui`, `tk web`, `tk review` and `tk skill` need a clone.
- **The newest commands.** The latest release is 0.6.0. `tk finish`, `tk changes`, `tk pr`, `tk lease`, `tk daemon` and `tk mcp` came after it.

To check the installation, run `tk --help`. `tk version` works only inside a project that has a `.tasks/` folder. In another folder it prints `No .tasks workspace found`, and so does the last line of the install script, even when the binary is in place.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-quick-start-dark.svg">
  <img src=".github/assets/section-quick-start-light.svg" alt="Quick start: tasks / create, ready, close" width="100%">
</picture>

## Quick start

Create two issues in your project, where the second one waits for the first:

```console
$ tk init
$ tk create "Add the orders table"
✓ Created issue tk-brs — Add the orders table
$ tk create "Write the orders API" --deps tk-brs
✓ Created issue tk-9p2 — Write the orders API
$ tk ready
○ tk-brs ● P2 Add the orders table
$ tk close tk-brs
✓ Closed tk-brs — Add the orders table
$ tk ready
○ tk-9p2 ● P2 Write the orders API
```

The IDs are random, so yours are different. The lists also print a legend, left out here.

| Next                                   | Command                        |
| -------------------------------------- | ------------------------------ |
| Take the first ready issue             | `tk ready --claim`             |
| Read one issue                         | `tk show <id>`                 |
| Write a comment                        | `tk comment <id> "text"`       |
| See what waits, and for which issue    | `tk blocked`                   |
| See the chain of dependencies          | `tk tree`                      |
| Read the output from a script          | `--json` or `--markdown`       |
| Work on a project in another folder    | `tk -C <folder> ready`         |

The [command reference](docs/src/content/docs/cli.md) has every command and flag.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-what-is-ready-dark.svg">
  <img src=".github/assets/section-what-is-ready-light.svg" alt="What is ready: tasks / dependencies decide" width="100%">
</picture>

## What is ready

An issue is ready when three things are true: its status is `open`, its defer date has passed or was never set, and every issue that blocks it is `closed`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/diagram-ready-dark.svg">
  <img src=".github/assets/diagram-ready-light.svg" alt="Closing one issue frees the next one. Three issues form a chain: the orders table blocks the orders API, and the API blocks the orders page. At first only the table is ready, and the other two wait. After tk close on the table, the table is closed and the API is ready. The page still waits for the API. Ready means that the status is open, no defer date is ahead, and every blocker is closed." width="100%">
</picture>

`tk create "B" --deps A` and `tk dep add B A` say the same thing: A blocks B. A parent does not block its children, and an approved or archived issue still blocks until it is closed.

`tk ready --claim` takes one ready issue, sets it to `in_progress` and assigns it to you in one step. When several people or agents run it at the same time on one tracker, only one gets each issue.

Know these limits before you rely on the list:

- **It reads 1,000 issues.** `tk ready` takes the first 1,000 issues by ID, closed ones included, and only then checks what blocks them. In a bigger tracker it can miss a ready issue or show a blocked one. Pass `--limit 100000`, and never a small limit.
- **The order is not the priority.** The list follows the ID, which is random. For the most urgent work, ask for it: `tk ready --priority 0 --claim`.
- **A wrong ID blocks nothing.** `tk` accepts a dependency on an issue that does not exist, without a warning.
- **A cycle never becomes ready.** `tk` also accepts two issues that block each other.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-where-the-data-lives-dark.svg">
  <img src=".github/assets/section-where-the-data-lives-light.svg" alt="Where the data lives: tasks / files, SQLite, PostgreSQL" width="100%">
</picture>

## Where the data lives

| Storage          | Start it with                   | The issues are in                                          |
| ---------------- | ------------------------------- | ---------------------------------------------------------- |
| Files, the default | `tk init`                     | `.tasks/issues/*.json`, one file for each issue            |
| SQLite           | `tk init --backend sqlite`      | `tasks.db`, in `.tasks/`                                       |
| PostgreSQL       | `tk init --backend postgres`    | The database in `TASKS_DATABASE_URL`                       |

The settings are in `.tasks/config.json`. `tk` looks for `.tasks/` in the current folder and then upward, until the root of the Git repository. Every worktree of a repository uses the tracker of the main checkout.

To keep the issues in Git, commit `.tasks/` without the state of your machine. The events log holds your user and machine name, and it conflicts on every merge:

```gitignore
.tasks/events.*
.tasks/.lock
.tasks/cursors.json
.tasks/inbox.json
.tasks/leases.json
.tasks/runtime.json
.tasks/web-workspaces.json
.tasks/activity.ndjson
```

Two branches that change different issues then merge without a conflict. Two branches that change the same issue conflict in its file. Two clones can also claim the same issue, because neither sees the other: use PostgreSQL when several machines share one tracker.

`tk backup` copies the tracker. `tk switch-backend sqlite` moves the issues, comments and dependencies to another storage, but not the sprints, agents, runs or history. Read [Storage](docs/src/content/docs/cli.md#storage) before you switch.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-what-else-it-does-dark.svg">
  <img src=".github/assets/section-what-else-it-does-light.svg" alt="What else it does: tasks / interfaces, review, agents" width="100%">
</picture>

## What else it does

| You want to                                        | Use                                                        | Read                                                                              |
| -------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| See a list, a board and a graph in the terminal    | `tk tui`                                                   | [Terminal UI](docs/src/content/docs/overview.md#terminal-ui)                      |
| See them in the browser                            | `tk web`, and `tk web stop`                                | [Interfaces](docs/src/content/docs/cli.md#interfaces)                             |
| Do each issue in its own branch and worktree       | `tk work <id>`, then `tk finish <id> --session <name>`     | [Task and review loop](docs/src/content/docs/overview.md#task--review-loop)       |
| Read the diff of an issue, comment and approve     | `tk review <id>`                                           | [Review](docs/src/content/docs/overview.md#review)                                |
| Plan in sprints and epics                          | `tk sprint start <name>`, `tk create "Title" -t epic`          | [Sprints](docs/src/content/docs/overview.md#sprints)                              |
| Give coding agents the tracker as tools            | `tk mcp`, `tk onboard install`                             | [Agents](docs/src/content/docs/cli.md#agents-runs-and-leases)                     |
| Import from beads, which stays unchanged           | `tk migrate`                                               | [Migration](docs/src/content/docs/overview.md#migration-from-beads)               |
| Call it from TypeScript                            | A clone of the repository, because no package is on npm    | [Use it from code](docs/src/content/docs/library.md)                              |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-development-dark.svg">
  <img src=".github/assets/section-development-light.svg" alt="Development: tasks / build and test" width="100%">
</picture>

## Development

You need Bun 1.3 or newer. The tests import the built packages, so build first:

```sh
bun install
bun run build
bun test packages/*/test/*.test.ts
```

| Command            | What it does                                                    |
| ------------------ | --------------------------------------------------------------- |
| `bun run build`    | Builds every package                                            |
| `bun run check`    | Runs `tsc` in each package                                      |
| `bun run test:tui` | Runs the tests of the terminal interface                        |

| Path                                                                 | What                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`packages/domain`](packages/domain)                                 | The issue, its states and its rules                                      |
| [`packages/application`](packages/application)                       | The ports that every storage implements                                  |
| `packages/file`, `packages/sqlite`, `packages/postgres`              | The three storages                                                       |
| [`packages/surface`](packages/surface)                               | The operations that every interface calls                                |
| `packages/cli`, `packages/tui`, `packages/web`                       | The command line, the terminal interface and the browser interface       |
| [`docs/`](docs/src/content/docs/architecture.md)                     | The documentation site: architecture, structure, tests, conventions      |
| [`CHANGELOG.md`](CHANGELOG.md)                                       | The changes of each version. A release needs its section here            |
| [`AGENTS.md`](AGENTS.md)                                             | Rules for contributors and their agents                                  |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-license-dark.svg">
  <img src=".github/assets/section-license-light.svg" alt="License: tasks / no license file yet" width="100%">
</picture>

## License

The repository has no LICENSE file, so it does not state how you may use the code.

`tk` is inspired by [beads](https://github.com/steveyegge/beads), by Steve Yegge, and reads and writes its issue format. The diff viewer in `packages/review` comes from [Hunk](https://github.com/modem-dev/hunk), which is under the MIT license.
