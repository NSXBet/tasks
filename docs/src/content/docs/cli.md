---
title: "Command reference"
order: 10
---
# Command reference

Every command of `tk`, by subject. `tk help <command>` prints the flags of one command. The [README](https://github.com/NSXBet/tasks#readme) has the installation and the first commands.

Replace `<id>` with the ID of an issue, such as `tk-brs`.

## Global flags and variables

| Flag                       | What it does                                                         |
| -------------------------- | -------------------------------------------------------------------- |
| `--json`                   | Prints JSON                                                          |
| `--markdown`, `--md`       | Prints Markdown. A list has `---` between its issues                 |
| `--readonly`               | Rejects every write                                                  |
| `-C`, `--directory <path>` | Runs in another folder, as `git -C` does                             |
| `--actor <name>`           | Sets who makes the change                                            |
| `-h`, `--help`             | Prints the help                                                      |

| Variable             | What it does                                                               |
| -------------------- | -------------------------------------------------------------------------- |
| `TASKS_DATABASE_URL` | The PostgreSQL address. `tk init --url-env` chooses another variable       |
| `TK_WEB_PORT`        | The port of `tk web`, 21579 by default                                     |
| `TK_SESSION`         | The session of an agent, for `tk finish` and `tk watch`                    |
| `NO_COLOR`           | Turns the colors off                                                       |
| `TK_BIN_DIR`         | The folder where the install script puts the binary                        |

## Issues

| Command                                             | What it does                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| `tk create "Title"`                                 | Creates an issue                                                           |
| `tk q "Title"`                                      | Creates an issue and prints only its ID                                    |
| `tk show <id>`                                      | Shows one issue                                                            |
| `tk list`                                           | Lists the issues                                                           |
| `tk ready`, `tk ready --claim`                      | Lists the ready issues, or takes the first one                             |
| `tk blocked`                                        | Lists the blocked issues                                                   |
| `tk update <id>`                                    | Changes fields. `--claim` takes the issue                                  |
| `tk close <id> --reason "text"`, `tk reopen <id>`   | Closes an issue, or opens it again                                         |
| `tk defer <id> <until>`, `tk undefer <id>`          | Hides an issue from `tk ready` until a date, 24 hours by default           |
| `tk comment <id> "text"`, `tk note <id> "text"`     | Adds a comment, or adds to the notes                                       |
| `tk assign <id> <user>`, `tk priority <id> <0-4>`   | Sets the assignee, or the priority. 0 is the most urgent                   |
| `tk tag <id> <label>`, `tk label add`, `tk label rm` | Adds or removes labels                                                    |
| `tk search "text"`                                  | Searches the text of the issues                                            |
| `tk query "title~bug"`                              | Filters by one field, with `=`, `!=` or `~` (contains)                     |
| `tk history <id>`                                   | Shows who changed what                                                     |
| `tk archive <id>`, `tk unarchive <id>`              | Takes an issue out of the lists, or brings it back                         |
| `tk delete <id>`                                    | Deletes issues and the references to them                                  |
| `tk rename <old> <new>`, `tk rename-prefix <new->`  | Changes an ID, or the prefix of every ID                                   |
| `tk duplicate <id> --of <id>`                       | Marks an issue as a duplicate                                              |
| `tk supersede <id> --with <id>`                     | Marks an issue as replaced by a newer one                                  |
| `tk todo add`, `tk todo done`, `tk todo list`       | A short way to keep issues of the type `task`                              |

`tk create` and `tk update` take the same fields:

| Field          | Flags                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------- |
| Kind           | `-t`, `--type`, `-p`, `--priority`, `--status`, `--labels a,b`                                 |
| People         | `--assignee`, `--owner`                                                                        |
| Time           | `--due`, `--defer-until`, `--estimate`                                                         |
| Text           | `--description` or `--stdin`, `--acceptance`, `--design`, `--notes`                            |
| Links          | `--deps`, `--parent`, `--branch`, `--spec-id`, `--external-ref`                                |
| Files and data | `--attach <path>`, `--attach-metadata k=v`, `--plan <path>`, `--metadata <json>`               |

`tk update` also has `--append-notes`, `--add-label`, `--remove-label`, `--set-metadata`, `--unset-metadata` and `--detach`. `tk types` and `tk statuses` print the values that `--type` and `--status` accept.

`tk list` filters with `--status`, `--parent`, `--assignee`, `--type`, `--priority`, `--label`, `--sprint`, `--archived` and `--limit`. The short forms are `--open`, `--closed`, `--all`, `--ready-to-review`, `--approved` and `--rejected`.

## Files on an issue

| Command                               | What it does                                                         |
| ------------------------------------- | -------------------------------------------------------------------- |
| `tk attach <id> <path>`               | Records the path of a file. The file itself stays where it is        |
| `tk attach <id> --evidence <path>`    | Copies the file into the `attachments` folder of `.tasks/`                           |
| `tk detach <id> <path>`               | Removes an attachment, and the copy if there is one                  |

[File attachments](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#file-attachments) explains the metadata and the plan file.

## Dependencies

| Command                                | What it does                                              |
| -------------------------------------- | --------------------------------------------------------- |
| `tk create "B" --deps A`               | Creates B, blocked by A                                   |
| `tk dep add B A`, `tk link B A`        | A blocks B                                                |
| `tk dep remove B A`                    | Removes the link. The help says `rm`, which is rejected   |
| `tk dep relate B A`, `tk dep unrelate` | Links two issues without blocking, or removes that link   |
| `tk dep list B`                        | Lists the links of an issue                               |

An issue is ready when its status is `open`, its defer date is not ahead, and every issue that blocks it is `closed`.

- **Only direct links count.** A parent does not block its children.
- **Only `closed` frees an issue.** An approved, rejected or archived issue still blocks.
- **Nothing checks the graph.** `tk` accepts an ID that does not exist, which blocks nothing, and a cycle, which is never ready. `tk doctor` reports neither.
- **`tk ready` reads 1,000 issues.** It takes the first 1,000 by ID, closed ones included, and then looks at what blocks them. `--limit` changes that first number, so a small limit can hide ready issues. Use `--limit 100000` in a big tracker.
- **The list follows the ID.** `tk ready --claim` takes the first ID. Add `--priority 0` to take urgent work first.

## Views

| Command                              | What it does                                                              |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `tk tree`                            | The epics and the chains of dependencies. Also `--all` and `--depth N`    |
| `tk graph <id>`                      | The chain of one issue. Without an ID it leaves chains out: use `tk tree` |
| `tk epic <id>`, `tk children <id>`   | The progress of an epic, or the children of an issue                      |
| `tk count`, `tk status`, `tk stats`  | Totals                                                                    |
| `tk stale --days 14`                 | Issues without a recent change                                            |
| `tk duplicates`                      | Issues that look the same                                                 |
| `tk orphans`                         | Open issues without assignee, label or dependency                         |
| `tk lint`                            | Issues without the recommended sections                                   |

`tk tree` shows a chain like this:

```console
$ tk tree
○ tk-brs ● P2 Add the orders table
└─▸ ○ tk-9p2 ● P2 Write the orders API  ← tk-brs
    └─▸ ○ tk-zbm ● P2 Show orders on the page  ← tk-9p2
```

## Interfaces

`tk tui`, `tk web` and `tk review` need a clone of the repository: the released binary does not contain them.

| Command                             | What it does                                                               |
| ----------------------------------- | -------------------------------------------------------------------------- |
| `tk tui`                            | Opens the terminal interface. `tk tui tk://board` opens it on the board    |
| `tk web`                            | Serves the browser interface. Also `-d`, `--open` and `--port N`           |
| `tk web stop`, `tk web port`        | Stops the server, or prints its address                                    |
| `tk daemon status`                  | Also `start`, `stop` and `restart`. The process behind `tk web`            |
| `tk mcp`                            | An MCP server on standard input and output, for agent clients              |
| `tk watch <id> --until "<query>"`   | Waits for a change. It exits with 124 after `--timeout`                    |
| `tk watch --drain`, `tk watch --follow "<query>"` | Prints what you missed, or prints changes until you stop it  |
| `tk inbox`                          | The runs you have not read                                                 |
| `tk runtime list`, `tk runtime activity` | The live watchers, and what they did                                  |

More: [terminal interface](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#terminal-ui), [waiting for review](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#waiting-for-review), [RPC API](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/rpc.md).

## Branches, review and pull requests

| Command                                       | What it does                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| `tk work <id>`                                | Takes the issue and opens a worktree on the branch `tk/<id>`               |
| `tk finish <id> --session <name>`             | Hands the commits over: the issue becomes `ready-to-review`                |
| `tk changes <id>`                             | Shows the commits, lines and files of the issue                            |
| `tk review <id>`                              | Opens the diff, with comments on its lines                                 |
| `tk comments <id>`                            | Lists the review comments                                                  |
| `tk comments send <id>`                       | Sends the open comments to the agent. Also `resolve`, `dismiss`, `reopen`  |
| `tk update <id> --status approved`            | Approves the issue. `rejected` sends it back                               |
| `tk pr create <id>`                           | Pushes the branch and opens a pull request with `gh`                       |
| `tk pr sync`, `tk pr show`, `tk pr merge`, `tk pr close` | Works on that pull request                                      |
| `tk worktree create <name>`                   | Also `list`, `info`, `remove` and `clean`                                  |
| `tk hooks install`                            | Installs the Git hooks. Also `uninstall`, `list` and `run`                 |

[Task and review loop](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#task--review-loop) follows one issue through all of them.

## Sprints

| Command                                 | What it does                                            |
| --------------------------------------- | ------------------------------------------------------- |
| `tk sprint start <name>`                | Starts a sprint. `--carry` brings the unfinished issues |
| `tk sprint add`, `tk sprint remove`     | Puts issues in the sprint, or takes them out            |
| `tk sprint move`                        | Moves issues to another sprint                          |
| `tk sprint close`, `tk sprint list`     | Closes a sprint, or lists them                          |

## Agents, runs and leases

| Command                                       | What it does                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| `tk onboard install`                          | Writes a section about `tk` in `AGENTS.md`. Also `check` and `remove`          |
| `tk skill`, `tk skill install`                | Prints the agent skill, or copies it into your project                         |
| `tk setup cursor`, `tk setup codex`           | Installs the hooks of that agent. `--remove` takes them out                    |
| `tk prime`                                    | Prints the context of the tracker for an agent                                 |
| `tk agent create`                             | Registers an agent. Also `list`, `get`, `update`, `archive`, `copy`, `issues`  |
| `tk runs`, `tk run show`                      | The work each agent did. Also `run cancel`, `run rerun` and `run message`      |
| `tk lease acquire`                            | Holds a shared resource for a time. Also `list`, `renew` and `release`         |

`tk skill` and `tk onboard install` need a clone too: the binary does not contain their text. The repository is also an extension for the omp agent: `omp install github:NSXBet/tasks`. More: [agents and runs](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#agents-and-runs), [agent extension](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#agent-extension-pi--omp).

## Setup

| Command                             | What it does                                                                |
| ----------------------------------- | --------------------------------------------------------------------------- |
| `tk init`                           | Creates `.tasks/`. Also `--prefix`, `--backend`, `--filename`, `--url-env`  |
| `tk where`                          | Shows the folder and the storage in use                                     |
| `tk doctor`, `tk ping`              | Opens the storage and checks it                                             |
| `tk update`                         | Without an ID, updates the binary. `--check` only looks                     |
| `tk version`                        | Prints the version, inside a folder that has a tracker                      |
| `tk quickstart`                     | Prints a short guide                                                        |

## Storage

`tk init` writes the choice of storage in `.tasks/config.json`, and every command reads it from there.

| Storage      | Command                        | Good for                                     | Limit                                                                   |
| ------------ | ------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| `file`       | `tk init`                      | Issues that travel with the code in Git      | Writes take a lock, but a write that fails halfway is not undone        |
| `sqlite`     | `tk init --backend sqlite`     | One machine                                  | One binary file, which Git cannot merge                                 |
| `postgres`   | `tk init --backend postgres`   | Several machines on one tracker              | You run the server                                                      |

Keep the PostgreSQL address in the variable, never in the file: the file goes to Git.

With files, commit `.tasks/` and ignore what belongs to one machine. The [README](https://github.com/NSXBet/tasks#where-the-data-lives) has the list. If the events log is committed, two branches conflict in it on every merge.

### Move data

| Command                            | Keeps                                    | Leaves out                                       |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------------ |
| `tk backup <path>`                 | The storage as it is                     |                                                  |
| `tk export`, `tk import`           | Issues, comments, dependencies, sprints  | Agents and runs                                  |
| `tk switch-backend <name>`         | Issues, comments, dependencies           | Sprints, agents, runs and history                |

This copies a tracker to another folder that has its own `.tasks/`:

```sh
tk -C old-project export | tk -C new-project import
```

Before `tk switch-backend`:

- Run it with `--dry-run` first. It prints how many issues would move.
- From files to SQLite, it fails when an issue is in a sprint, and nothing changes. From SQLite to files, it drops the sprint without a warning.
- The old data stays on disk, so you can go back.

### Import from beads

`tk migrate` reads a [beads](https://github.com/steveyegge/beads) tracker through `bd export` and does not change it. `--source jsonl` reads the exported file instead, `--dry-run` only counts, and `--on-conflict` takes `skip`, `overwrite` or `fail`. More: [migration from beads](https://github.com/NSXBet/tasks/blob/main/docs/src/content/docs/overview.md#migration-from-beads).

### Settings

`.tasks/config.json` has these keys:

| Key           | What it sets                                                                            |
| ------------- | --------------------------------------------------------------------------------------- |
| `prefix`      | The start of every ID, `tk` by default                                                  |
| `storage`     | `backend`, with `filename` for SQLite and `urlEnv` for PostgreSQL                       |
| `attachments` | Where copied files go: `store` is `fs`, `s3` or `postgres`                              |
| `webPort`     | The port of `tk web`                                                                    |
| `worktree`    | `dir`, `install`, and the commands `post_start`, `post_checkout` and `pre_end`          |
| `tuiImage`    | `width` and `height` of the pictures in the terminal interface                          |
