# Intent Verification Kit

Intent Verification Kit helps you and a coding agent agree on what a change should do. You describe the outcome in a short Markdown
file, called an **intent**, and approve it. The agent turns that intent into examples and runnable checks. The CLI
runs the checks and keeps the results in your repository.

Suppose the next shift needs a note listing unfinished tasks. The agent can test that an open task appears and a
finished one stays off the note. What about a cancelled task? All the checks can pass while the next shift still needs
information the agent left out. Once people use the note, you can record that it **partly** met the intent and link a
correction to the original change. [Try the ten-minute handover walkthrough](examples/handover/README.md).

Intent Verification Kit is a tool for intent-driven development, and this repository uses it for its
own development. The approach comes from [Intent-Driven Development](https://intentdrivendevelopment.org) (IDD).

It was called OpenIntend before, and older records still use that name; to move a project of that version, see [An old project](docs/old-project.md).
Its command is `ivk`, and a project keeps its files in `ivk/`.

## Documentation

- [The workflow](docs/workflow.md): who writes which files, risk classes, zones and gates.
- [Intents and specs](docs/intents-and-specs.md): intent files, specs, scenarios and deltas.
- [File formats](docs/file-formats.md): the project layout, every file under `ivk/` and the ledger.
- [Commands](docs/commands.md): exit codes, what commands share, and [one page per command](#commands).
- [Library](docs/library.md): what is public, the functions and the JSON Schemas.
- [Running a change as a loop](docs/loops.md): connect an agent, and the limits of the loop.
- [Hooks](docs/hooks.md): keep an agent to the process, and the limits of the hooks.
- [CI](docs/ci.md), [Development](docs/development.md): what CI runs, the guard workflow, tests, task issues and the evals.
- [Earlier workflow](docs/earlier-workflow.md), [Not built yet](docs/not-built-yet.md): how to read what the workflow before this one recorded, and planned features.

[docs/README.md](docs/README.md) lists every page. See also the
[handover walkthrough](examples/handover/README.md) and the [evals](evals/README.md).

## Install

**1. Install the CLI from source.** You need Node.js 26 or later.

```sh
git clone https://github.com/jasperdk/intent-verification-kit.git
cd intent-verification-kit
npm ci
npm run build
npm link
```

**2. Open a terminal at the root of the repository where you want to use it.**
Preview the setup, then apply it.

```sh
ivk init --dry-run
ivk init
```

`init` creates the `ivk/` folder and writes the agent's instructions in `AGENTS.md`. It also writes `ivk/README.md`, an overview of the project. If you need a line in `.gitattributes` or in `CLAUDE.md`, it prints the text for you to add. For your team and CI, the project has to bring `ivk` itself: see [Install the CLI in a project](docs/hooks.md#install-the-cli-in-a-project).
The hooks cover Claude Code unless you choose otherwise. For Codex, opencode or Pi, name them under `harnesses:` in `ivk/config.yaml`, then run `ivk hooks install`: see [Choose the harnesses](docs/hooks.md#choose-the-harnesses).

**3. Start your first change.** Give the change a name and identify the part of the system it affects (its
**capability**). In a terminal, `new` asks for the intent one question at a time. After setup, commands work from any
subfolder of the project.

```sh
ivk new shift-handover --capability shift-handover
ivk status shift-handover
```

Or let your agent start it. Paste this, with the behaviour you want:

```text
Read AGENTS.md. I want <the behaviour>. Open an ivk change for it, write the intent with me, and stop when it is
ready for my approval.
```

## The workflow in brief

Every change follows the intent-driven workflow. The workflow was called "intent-first" before; the archive, the ledger and dated documents still use that name.

A person makes three decisions on a change, in this order: **approve** the intent,
before any work is built; **accept** the verified result, before it is archived (only
at `high` risk, and only when a check leaves something to judge); and give a
**verdict** on the archived result once it is in use.
`ivk status <change>` says at any point what is next and whose step it is.

```mermaid
sequenceDiagram
    accTitle: From intent approval to a verdict in use
    accDescr: The owner approves the intent. The agent builds and asks Intent Verification Kit to verify the work. After checks pass and any required acceptance is recorded, the agent archives the change. Later the owner can record a verdict.
    actor Owner
    participant Agent
    participant CLI as Intent Verification Kit CLI
    Owner->>CLI: Approve the intent
    loop While work is needed
        Agent->>Agent: Write or revise the spec, tests and code
        Agent->>CLI: Verify the change
        CLI-->>Agent: Check results and fidelity report
    end
    opt High risk and acceptance required
        Owner->>CLI: Accept the verified result
    end
    Agent->>CLI: Archive the passing change
    opt After people use the change
        Owner->>CLI: Record a verdict
    end
```

- **Before work starts**, you run `ivk approve <change>` in a terminal. It opens a pull request. Merge it and pull:
  then the agent can start. That approval covers the intent and the
  change settings that affect the gate. When another change's archive edits the text it was written
  against and the agent takes that edit over word for word, the approval is kept and you are not asked
  again: `status` names each [carried edit](docs/workflow.md#carried-edits).
- **While building**, the agent first runs `ivk verify <change> --red`, before writing product code: the checks
  of each new scenario must be seen failing ([red before green](docs/intents-and-specs.md#red-before-green)). Then it
  runs `ivk verify <change>` and reads the results in `fidelity.md`. If the intent leaves a question too
  important to guess, the agent records it with `ivk block` and hands it back to you. A harness can use
  `ivk loop` to decide whether to start another round.
- **Before archive**, a high-risk change needs your acceptance if a row is unchecked or your last answer was
  `fix`. A project can tune this, and the intent sections each risk class requires, with its [risk
  policy](docs/workflow.md#the-risk-policy). A capability's stored risk only rises, unless an approved change lowers it with a
  [risk statement](docs/workflow.md#lowering-a-stored-risk). You can accept, request a fix, or send the intent back to be revised. `archive` can
  reuse a passing run if the checked files still match. Otherwise it runs the checks again.
- **Closing a change.** The closing pull request ends with `ivk archive <change>`, so one merge finishes the
  change, unless an acceptance is asked or the intent gate is closed. `ivk archive <change> --undo` comes before a
  later fix; after a merge of the default branch, run `archive` again. An outcome must be checkable in that pull request: see [Closing a change](docs/workflow.md#closing-a-change).
- **After people use the change**, you can record a verdict of `met`, `partly` or `missed`. The ledger keeps that
  judgment alongside the history of the work. After a week in use a change without one is named at the end
  of `ivk status`, and `ivk verdict --all` asks about each in one sitting and one pull request. For example, start a correction with
  `ivk new handover-fix --capability shift-handover --corrects shift-handover`.
  A correction [shows the fault first](docs/intents-and-specs.md#a-correction-reproduces-the-fault-first).

Who writes which files, when a design or a task list is worth writing, the risk classes, zones and the gates are in [docs/workflow.md](docs/workflow.md). Once the basics work, these build on them, each on its own page:

- **Contexts and rules**: capabilities can be grouped into contexts, `ivk/contexts/<context>/` ([docs/contexts.md](docs/contexts.md)), and a rule stated once in a rule set, `ivk/rules/`, binds every change it applies to ([docs/rules.md](docs/rules.md)).
- **Decisions** about how something is built: `### Decision: <name>` in `design.md`, published under `ivk/decisions/` and listed by `ivk decisions` ([docs/decisions.md](docs/decisions.md)).
- **Ids and states**: every outcome, constraint, criterion and decision has an id that never changes (`<capability>#O3`, `D<n>`), kept in `items.yaml`, and a state: `proposed`, `active`, `superseded` or `removed`. A `MODIFIED` item with `Supersedes: <id>` replaces one, which the owner approves under `items.supersede` in `change.yaml`; it closes the intent gate of every open change that names the item, also under the same name and text. Only a criterion leaves its `Serves:` and check lines out of what it promises, and a `Serves:` line names only its own capability's items ([Ids and states](docs/intents-and-specs.md#ids-and-states)).

## Terminology

| Framework term | In Intent Verification Kit | Note |
|---|---|---|
| Intent Specification | An intent file (`intent.md`) and a spec (`spec.md`) | Split in two: the person writes and approves the intent; the agent derives the spec from it, and nobody approves the spec. |
| Intent, Domain Context, Constraints, Ethical Considerations; Out of Scope (Intent Verification Kit's own) | The same headings in `intent.md` | Used as the framework uses them; Out of Scope is not an element of the framework. |
| Success Criteria, Validation | The intent's Outcomes; the spec's criteria, scenarios and `CHECK:` lines | The headings Success Criteria and Validation are used only by an [older intent format](docs/earlier-workflow.md#old-format-intents). |
| Human Gate | A gate, asked with `ivk gate <change> <step>` | A step stays closed until a person's recorded decision opens it. |
| Autonomy Boundary | The owner-only steps `approve`, `accept` and `verdict`, and the zones of `force_high` | See [Zones: the Autonomy Boundary](docs/workflow.md#zones-the-autonomy-boundary). |
| Risk Dial; Red, Amber and Green | Not built | A Risk Dial is not a risk class: `low`, `standard` and `high` decide what an intent must hold and whether an acceptance can be asked, and do not move with the verdicts. Red, Amber and Green are not built. |
| Intent Fidelity | The fidelity report (`fidelity.md`) and the owner's verdict (`met`, `partly`, `missed`) | Not a percentage here: the verdict is a word. The score on the ledger's [oldest lines](docs/earlier-workflow.md#old-ledger-lines) is computed from a report's rows, not measured in use. |
| Intent Hierarchy, Intent Promotion, Maturity Model, Human Layer and AI Layer | Not built | Intent Verification Kit has none of these. |

"IDD" and "intent-driven development" also name unrelated things: intent-driven.dev; intent-driven-development.com and
its `intent-cli`; the CircleCI article on intent-driven development; the Medium article "5 IDD architect decisions";
and [ArcBlock/idd](https://github.com/ArcBlock/idd), a Claude Code plugin that writes "Intent Driven Development".
Intent Verification Kit follows only [intentdrivendevelopment.org](https://intentdrivendevelopment.org) and takes no terms from the others.

## Commands

Every command exits `0` on success, `1` when the workflow refuses or a check fails, and
`2` for wrong usage or a project file it cannot use; for [`loop`](docs/commands/loop.md)
the exit code is the answer. Every option is on its command's page; what they share is in [docs/commands.md](docs/commands.md).

| Command | What it does | Who |
|---|---|---|
| [`init`](docs/commands/init.md) | Make a folder a project and tell its agents the rules | anyone |
| [`new`](docs/commands/new.md) | Start a change | anyone |
| [`validate`](docs/commands/validate.md) | Check intents, specs and deltas | anyone |
| [`gate`](docs/commands/gate.md) | Is a step open? | anyone |
| [`status`](docs/commands/status.md) | Where a change stands and what is next | anyone |
| [`loop`](docs/commands/loop.md) | May the agent stop? Exit `0` stop, `1` continue | anyone |
| [`block`](docs/commands/block.md) | Hand a change back to the owner, or lift that block | anyone |
| [`instructions`](docs/commands/instructions.md) | Explain a file and print its template | anyone |
| [`show`](docs/commands/show.md) | Outline a change or a capability | anyone |
| [`approve`](docs/commands/approve.md) | Approve the intent, before any work is built; [`--all`](docs/commands/approve.md#ivk-approve---all---no-pr) every intent that waits | a person |
| [`verify`](docs/commands/verify.md) | Run the checks, or `--list` them | anyone |
| [`accept`](docs/commands/accept.md) | Accept the verified result of a `high` change, before it is archived, when a row is unchecked | a person |
| [`archive`](docs/commands/archive.md) | Publish on the latest passing run, or run the checks again first; `--undo` takes back an unmerged archive | anyone |
| [`verdict`](docs/commands/verdict.md) | Judge an archived result in use; `--all` asks about each waiting one in one sitting | a person |
| [`decisions`](docs/commands/decisions.md) | List the current decisions of the project, a context or a change | anyone |
| [`ledger`](docs/commands/ledger.md) | List archived changes, verdicts and corrections per risk class; `--check` the chain and the canonical files | anyone |
| [`hooks install`](docs/commands/hooks.md#ivk-hooks-install), [`hooks status`](docs/commands/hooks.md#ivk-hooks-status---json) | Install the hooks that keep agents to the process, or show their state | anyone |
| [`skills install`](docs/commands/skills.md#ivk-skills-install---dry-run), [`skills status`](docs/commands/skills.md#ivk-skills-status) | Install the skill that leads an agent to the spec instructions (its effect is not measured yet), or show its state | anyone |
| [`hook`](docs/commands/hook.md) | Answer a harness's hook, run by the harness: Claude Code, Codex, opencode ([no stop check](docs/hooks.md#opencode)) or Pi | a harness |
| [`guard`](docs/commands/guard.md) | Report every way a branch breaks a process rule | anyone, CI |
| [`override`](docs/commands/override.md) | Write the owner's own edit of an approved file a hook refuses | a person |

The commands a person runs, `approve`, `accept` and `verdict`, commit what they recorded and
open a pull request for it: see [An owner step opens its own pull request](docs/commands.md#an-owner-step-opens-its-own-pull-request). `publish:` in `config.yaml` sets another route than `github`: `none`, or a `command` of your own,
run with your permissions and reported by the guard when changed ([details and a GitLab recipe](docs/file-formats.md#publishing-owner-steps)). A project can replace the templates, in
`ivk/templates/`, and add rules, in `ivk/instructions/`: see [Project guidance](docs/commands/instructions.md#project-guidance).

**Use from code.** The public interface is the CLI (commands, options, exit codes, `--json` output), the library and
the JSON Schemas in `schemas/` of every file format and `--json` output.
`import { parseIntentFile } from 'ivk'` also gives `validateIntentFile`, `parseSpec`, `validateSpec`,
`parseDelta`, `checkDelta` and `loadChange`, with their types. Everything else may change in any release: see
[docs/library.md](docs/library.md).

## Event commands

An `on:` map in `config.yaml` names shell commands to run after a change is `approved`, `verified`, `blocked`,
`accepted` or `archived` ([details](docs/file-formats.md#event-commands)). They run with the permissions of
whoever runs the step; what they send leaves the project. The guard sees only the files an `approved` or
`accepted` command names, not what they import or call: use a program outside the repository or a self-contained
file that imports nothing else from it.

## Limits

- **A spec is a script.** `verify` and `archive` run commands taken from files in the repository, with the permissions
  of whoever runs them. Read a spec before you run it, as you would a script.
- **A change after an acceptance is recorded and shown, not refused.** It does not close the `accept` gate or ask
  anyone again: code changed after an acceptance is archived when its checks pass. A line that says nothing changed
  says only that the person saw the files that were published, not that the result is right; one that says files
  changed (other merged work counts too) does not say it is wrong: see [its page](docs/commands/archive.md#files-changed-after-an-acceptance).
- **A `high` change whose checks all pass is archived with nobody looking.** The agent that did the work also wrote
  the checks, and a person is asked only about what the spec declares unchecked. Work that is wrong in a way its own
  checks do not see goes through; the verdict is where that is found out. A ledger line with `"review":null` at `high`
  says nobody was asked to accept the result.
- **A passing check proves only what the command tests.** The agent writes both the scenario and the check, so
  `verify` cannot show that the intent was met. A command that matches no test, such as a mistyped test name, can
  still exit `0` and pass; for a change with `red: required` such a check passes in the red run too, so it is never
  seen red and the change does not verify. The verdict is the measurement.
- **A red run is a record, not proof of order.** One written by hand, or a test file weakened after it, shows only where
  CI [replays](docs/commands/verify.md#replay-a-red-run---replay) it, and a replay does not show that a test is good.
- **What counts as red.** A test selection is red only when its report lists a failed test; when a test file did not
  load, its report could not be read, or no test failed, that is an error, not red. Any other command is judged by
  its exit code alone, where `126` and `127` (not found or not executable) are errors. A red check is no proof that it
  tests the missing behaviour: see [the red run](docs/commands/verify.md#record-a-red-run---red).
- **An approval, an acceptance and a verdict are records, not proof.** The commands that record them refuse to run
  without an interactive terminal, but anyone who can write to the repository, including an agent with shell access,
  can edit `change.yaml` or the ledger directly. The gates govern what the CLI will do; they do not make the files
  tamper-proof.
- **A loop has limits of its own.** The round count is a record, the agent writes the checks it loops against, and a
  block can be lifted by the agent: see [Limits of the loop](docs/loops.md#limits-of-the-loop).
- **Which failures the layers catch.** The CLI, the Claude Code hook and the CI guard each catch some failures and
  miss others; [`evals/GUARDS.md`](evals/GUARDS.md) is the table, generated from scenarios that `npm test` runs,
  misses included.
- **Line endings count.** An approval is a hash of the file's bytes, so a checkout that rewrites line endings makes every
  approval read `stale`: see [Line endings](docs/file-formats.md#line-endings).
- **Archive is not safe against interruption or concurrent use.** Do not run two archives in one project at once, and
  check one that was killed part-way by hand: see [An interrupted archive](docs/commands/archive.md#an-interrupted-archive).
- **The hooks have limits of their own.** They bound a cooperating agent of a [chosen harness](docs/hooks.md#choose-the-harnesses)
  (`harnesses`; none named: Claude Code) and are not a security boundary: see [Limits of the hooks](docs/hooks.md#limits-of-the-hooks). They do not hold back product code while the intent gate is closed: rule 3 in `AGENTS.md` asks the agent to wait for the approval, and outside a zone nothing checks it.
- **The guard binds only as a required check, and the label covers what is pushed after it.** Make `guard`
  required, turn on "Require branches to be up to date", and make `.github/workflows/**` a zone: see
  [Hooks](docs/hooks.md). A notice the label turns a finding into names who each added record says made it; read
  it before merging. The guard judges a pull request from a fork; no real one has been seen yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [CLAUDE.md](CLAUDE.md) for the rules for people and agents working
on Intent Verification Kit itself. Report a security problem as [SECURITY.md](SECURITY.md) says, not in an issue.

## License

MIT, see [LICENSE](LICENSE).
