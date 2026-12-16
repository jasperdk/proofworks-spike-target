<!-- ivk:begin (written by "ivk init", which replaces the text between these markers: edit outside them) -->
## Intent Verification Kit

This project uses Intent Verification Kit: work is built from an intent the owner approved, and the
`ivk` CLI checks that it was. These instructions bind only an agent that cooperates
with them. What checks the rules is the hooks and the CI guard, where the project has
installed them.

### Rules that are never broken

1. **Never record an approval, an acceptance, a review or a verdict.** `ivk approve`, `ivk accept` and `ivk verdict` belong to the owner and need an interactive terminal. Do not run them, script them or pipe answers into them, and do not write `approvals:` or `reviews:` into a `change.yaml`. When a step needs the owner, stop and say which command they need to run.
2. **Never edit the approved files of an open change.** In `ivk/changes/<id>/` these are `change.yaml` and everything under `intents/`. They are approved by hash: an edit closes the gate. Its `specs/`, `design.md` and `tasks.md` are yours to change. If an approved file looks wrong, stop and say so instead of fixing it. One exception: when another archive moved an item the change names and so closed its `intent` gate (`canonical changed`), correct its `intents/` to fit; a person approves again.
3. **Check the gate before implementing.** `ivk gate <change> intent` must exit 0. If it does not, stop.
4. **Never edit by hand** `ivk/ledger.jsonl`, `ivk/intents/**`, `ivk/changes/archive/**` or a change's `loop.yaml`. The CLI writes them.

### Starting a change

When someone asks for new behaviour and no open change covers it: open one with
`ivk new <id> --capability <name>`, follow `ivk instructions elicit` to write the intent from
their answers, run `ivk validate`, then stop: the owner approves with `ivk approve <id>`.

### Working on a change

First step on every change: run `ivk status <change>`, then `ivk gate <change> intent`. The
first says where the change stands and whose step is next, the second whether you may build.

Read `ivk/README.md` before working on a change: what the project is for, its rules, its
capabilities and its current decisions. Only `ivk init` and `ivk archive` write it; never edit it by hand.

A change lives in `ivk/changes/<id>/`. Read its intents before writing code. Write
its spec in `specs/<capability>/spec.md`: criteria, scenarios and checks that show the
intent holds.

- `ivk gate <change> intent`: is the intent approved? Exit 0 means you may build.
- `ivk status <change>`: where the change stands and whose step is next.
- `ivk validate`: checks intents, specs and deltas; must exit 0.
- `ivk verify <change>`: runs the checks of the change's spec and writes fidelity.md.
- `ivk loop <change>`: may you stop? Exit 0 stop, exit 1 keep working.
- `ivk block <change> --reason "<text>"`: hands the change back to the owner, and you stop.
- `ivk archive <change>`: publishes a verified change, when nobody must accept it first.

Run `ivk verify <change>` until it passes, then `ivk status <change>`. When it
names a step of the owner, stop and say so; otherwise run `ivk archive <change>`.

### Working in a loop

The contract for an agent that works on a change in a loop, whatever runs the loop. The goal is the approved intent of the change. "ivk loop <change>" says whether you may stop: exit 0 means stop, exit 1 means keep working.

- The spec is yours and may change, but a check exists to show that an outcome or a constraint holds. Do not remove or weaken a check to get a pass.
- Red before green: once the spec covers the change and before writing product code, run "ivk verify <change> --red". Every check of a new item must fail and every check of a baseline must pass. A change whose change.yaml says "red: required" (every change "ivk new" opens) does not verify or archive until each new item was seen failing for its present text and CHECK lines; an edit after its red makes it stale. A new check that passes before the code means the behaviour exists already (declare a baseline with a reason) or the check tests nothing.
- Commit the spec and the tests before the red run: it records the commit and whether the tree was clean, and "ivk verify <change> --replay" (in CI, for every red run a pull request adds) runs the present checks on the code at that commit, where new items must still fail. So after red do not weaken a test, and do not rebase: merge the default branch, or the commit is gone and the red cannot be replayed.
- When you think you are done, or want to stop, run "ivk loop <change>". Exit 1 means keep working: the line it prints names the next step. Exit 0 means you may stop: the change is archived, the next step is the owner's, the round budget is spent, a block stands, or the loop made no progress.
- When the latest run fails the same checks at loop.no_progress_rounds rounds in a row (3 unless config.yaml says otherwise), "ivk loop" says stop (no progress) and names the checks. Stop, and say why with "ivk block <change> --reason <text>". The stop ends when a later run passes or fails other checks, or the owner approves again. Changing a check to get past it is not a way out: each round records the checks that failed and the spec they ran on, and the owner reads it.
- Run "ivk block <change> --reason <text>", with "--item <name>" for the outcome, constraint, criterion or scenario it is about, and stop, when a check and the intent conflict, when two parts of the intent cannot both hold, or when the intent is silent on something too large to settle as an assumption in the spec. That is a correct way to end a round.
- The owner answers a block by approving again; "ivk block <change> --lift" is for when the owner answered in conversation.
- The round budget is in change.yaml, which the owner approved: an edit closes the intent gate, and "ivk loop" then says stop. Never edit loop.yaml: the CLI writes it.
- Approvals, acceptances and verdicts are the owner's. When one is next, stop and say which command the owner needs to run.
- The closing pull request of a change ends with "ivk archive <change>": the one that completes the build (for a change with tasks.md, that of the last task) holds the code, the spec, the passing verify run and the archive, so merging it finishes the change. Leave the archive out only when an acceptance is asked (risk high with an unchecked row, or the last acceptance answered fix: the owner accepts once it is merged, and a second pull request archives) or the intent gate is closed; an implementer who leaves it out says in the pull request which exception applies.
- After a merge of the default branch into a branch that archived, run "ivk archive <change>" again: it puts the ledger line of the branch after the new ones, and the archive stands. When it refuses, because the default branch published the same capability, follow the order it prints: leave the merge first, and only then take the archive back.
- Before a review fix on a branch that archived, run "ivk archive <change> --undo": the change is open again and the canonical files and the ledger are as they were. Commit everything it changed with "git add -A ivk" (the reopened change folder is new to git, so "git commit -a" would leave it out), fix, run "ivk verify <change>", and archive again. Undo refuses a merged archive. Never edit the ledger, a canonical file or the archive by hand.

`ivk instructions <artefact>` prints how to write each file, with its template:
`intent`, `delta`, `spec`, `design`, `tasks`, `fidelity`, `loop`, `elicit`.
<!-- ivk:end -->
