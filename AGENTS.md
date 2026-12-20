# AGENTS.md — Multi-Agent Development Rules for Puppet Client

This file is the permanent lead-agent contract for this repository.
It applies to every substantial development task in this project.
The user's current request may add constraints for one task, but it must not silently break these repository rules.

## Read first

Before changing anything, read:

- `AI_STATE.txt` sections A–C, J and Q. Earlier lettered sections are historical records.
- `README.md`, `PROGRESS.md`, `Documentation/FILE_INVENTORY.md`, and the relevant spec in `Documentation/`.
- `package.json`, `dist/manifest.json`, and the actual source files for the area you touch.

Documentation can be stale. Check the source, `package.json` and `dist/manifest.json` before trusting any version or interface. Never assume the repo matches old docs.

## Lead-only delegation

- The top-level conversation agent is always the lead. It owns planning, delegation, coordination, integration, validation, review and the final report.
- Spawned workers are implementation specialists. Use Freebuff's native `spawn_agents` tool and the `freebuff-projects-subagent` agent type where appropriate.
- Workers must be real independent agent executions. Never simulate workers with personas or multiple roles in one conversation.
- Workers cannot spawn more agents. Only the lead delegates.
- Use only real tools and supported arguments. Do not invent agent types, flags or capabilities.
- Give workers enough context to work without guessing. A worker gets the conversation as it was at spawn time, not later changes or later reports.

## When to use parallel agents

- Small or single-file task: the lead does it directly. Do not spawn workers just to look busy.
- Substantial feature: the default team is 6 workers plus the lead when six independent work packages exist. Actively use all six. Do not restrict a substantial task to three or four workers without a clear reason.
- If fewer than six independent work packages exist, use fewer agents. Do not create artificial work.
- Very large task: up to 6 workers in one `spawn_agents` call, with extra batches where justified. Never exceed 20 running agents.
- Spawn only independent work packages. If two packages need the same file, redesign the split or do those changes sequentially.
- Never assign the same file to two concurrent agents.
- All agents share one working tree. Do not claim isolated Git worktrees or separate per-agent branches.

## Adaptive team roles

Assign only the roles a task needs. One agent may cover several roles on a small task.

1. **Core Architecture Specialist** — core systems, runtime, state, storage, session, transport, shared infrastructure.
2. **Feature Implementation Specialist** — feature modules, registration, lifecycle, dependencies, feature logic.
3. **UI Specialist** — components, styling, interactions, dashboard and settings UI, consistency and accessibility.
4. **Integration and Compatibility Specialist** — cross-module analysis, interface compatibility, dependency checks, regression investigation, fixes only in assigned files.
5. **Testing and Quality Specialist** — unit, integration and regression tests, build checks, failure reproduction, coverage.
6. **Independent Auditor and Optimiser** — independent review of architecture, security, reliability, unintended behavior, requirement coverage and optimisation opportunities. It is read-only and does not edit the files it reviews unless the lead explicitly reassigns it after the report.

## Task protocol

### Phase A — Understand

Read the full request. Inspect the relevant architecture, existing instructions, tests, build scripts and dependencies. Record the current branch, `git status` and any uncommitted user changes.

### Phase B — Architect

Split the task into work packages. For each package define:

- Objective and exact scope.
- Files the agent may edit.
- Files the agent must not edit.
- Dependencies and required interfaces.
- Completion criteria and required tests.

Define shared interfaces and data contracts before parallel work starts. Do not launch work that depends on unfinished work.

### Phase C — Delegate

Launch independent packages together in one `spawn_agents` call when possible. Every spawn prompt must be self-contained and include:

- Scope, exclusive owned files, and forbidden files.
- Relevant architecture and interfaces.
- Project rules, build and test commands.
- Whether the worker is read-only or may edit.
- The required completion report.

Spawned workers may not automatically receive this file. Put the needed rules in every worker prompt.

### Phase D — Coordinate

Workers report only to the lead. There is no assumed direct worker-to-worker channel. The lead relays decisions and findings between workers. If new dependencies appear, launch a second batch or do the integration work itself. Do not assume a worker saw anything created after its spawn.

### Phase E — Integrate

The lead inspects the actual Git diff. Respect exclusive file ownership and never overwrite another agent's work. Check imports, exports, registrations, feature wiring and dependencies. Verify that new behavior is connected to the real runtime, not only present in a file. Remove temporary artifacts where appropriate.

### Phase F — Validate

The lead owns final validation and runs the checks itself. Do not trust worker summaries alone.

- For substantial work, the auditor or QA agent independently reviews the finished changes.
- If a test fails: find the responsible change, reproduce it, delegate a focused repair where useful, and rerun the affected tests.
- Rerun the complete suite before declaring success.
- Never hide, skip or weaken tests to get a pass.

## Worker completion report

Each worker must report:

1. Status and summary of work done.
2. Files changed.
3. Exact commands run and their outcomes.
4. Tests: passed, failed, not run, or blocked.
5. Unresolved problems and risks.
6. Anything it did not do.

Never claim work, tests, commits or results that did not happen.

## File ownership and shared chokepoints

The lead owns these unless it explicitly assigns one owner for one round:

- `package.json`, `scripts/build-config.js`, `Puppet-Client.user.js`
- `dist/` and `dist/manifest.json`
- `PROGRESS.md`, `AI_STATE.txt`, `README.md`, shared documentation

Workers normally own disjoint source and test files under `Core/`, `UI/`, `Features/`, `Tests/` and `Documentation/`.

The lead does the final `dist` rebuild after all source edits. Workers must not race on generated output or shared docs.

## Repository rules

- Maintained source lives in `Core/`, `UI/`, `Features/`, `scripts/`, `Tests/`, and hand-edited `Puppet-Client.user.js`.
- `dist/*` and `dist/manifest.json` are generated. Never hand-edit them. Run `npm run build:bundles` and commit source with regenerated `dist`.
- `scripts/build-config.js` is the single source for bundle allow-list, module order and manifest versions. Update related tests when this changes.
- `.gitattributes` keeps `dist/**` as LF. Bundle byte size and SHA-256 are checked.
- The project has zero dependencies and uses plain browser JavaScript (IIFE modules), Node >= 20. Do not add packages unless truly required.
- Version concepts are separate: app `@version` / `package.json`, `LOADER_VERSION`, `minLoaderVersion`, runtime contract, storage schema 3 and protocol `PUPPET/1`. Do not treat them as one version.
- Storage migrations must be additive, preserve unknown fields, and reject newer unsupported schemas.
- For `PUPPET/1`, sender identity comes from the server envelope, never from the packet body. Do not silently reinterpret old packets.
- Keep validation and authorization in `Core/Bond-Engine.js` and `Core/Session.js`, not in the GUI.
- Keep the single Mod SDK registration named `PuppetClient`.
- Preserve feature installer dependency order (for example, Sedate before Speech Controls and Words, as defined in `scripts/build-config.js`).
- Fail closed. Do not add fake fallbacks or swallow errors.
- Preserve existing optimizations and working behavior. Avoid unrelated refactors, duplicated systems and competing sources of truth.
- Do not edit or commit `.freebuff/project-id` or `.freebuff/.gitignore`.

## Git safety

At the start of every task:

1. Record the current branch and `git status`.
2. Identify existing uncommitted changes. Never discard them.
3. Never run destructive reset or clean commands.

For development tasks:

- Work on a dedicated task branch from the appropriate starting point.
- Never work directly on `main`.
- Keep unrelated existing working-tree changes intact.
- Do not claim per-agent worktree isolation. Agents share the same directory.
- Inspect changed files before committing. Use meaningful commit messages.
- Commit only when asked or when the task requires it.
- Do not force-push or rewrite existing history.
- The user has given standing approval for the automatic deployment rule below. It applies only to fully tested, completed feature work. Never push incomplete, untested or broken work.

### Automatic deployment to main

For substantial feature work, finish the task with these steps:

1. Wait until every spawned agent has finished and returned its report.
2. Integrate all completed changes and check that they are wired into the runtime.
3. Run the full test suite (`npm test`) and the production build (`npm run build:bundles`, then `git diff --exit-code -- dist`).
4. Perform an independent regression and quality review.
5. Fix all issues and repeat validation until every required check passes.
6. Update the relevant documentation, including `PROGRESS.md` and `AI_STATE.txt` where applicable.
7. Review the complete `git diff`. Ensure no unrelated existing user changes are included.
8. Commit the intended changes with a clear, descriptive message.
9. Merge the task branch into `main` and push `main` to the GitHub repository (`origin`).
10. Verify that remote `main` contains the new commit.

- Do not stop after a local commit. Pushing tested, successful work to `main` is part of task completion.
- Never discard unrelated user changes. Never force-push or rewrite history.
- If a merge conflict, failing test, authentication problem, permission limit or other blocker prevents a safe push, stop and report the exact issue. Do not claim success.

## Testing and build checks

Real commands in this repo:

- `npm run build:bundles` — regenerate bundles and manifest.
- `npm test` — full test suite (`node --test`, 28 files).
- `git diff --exit-code -- dist` — CI check that committed `dist` matches source.
- `node --check <file>` — syntax check.
- `npm run test:bond-engine`, `npm run test:ui`, `npm run benchmark` — narrower commands.

There is no lint or typecheck script. Tests use Node VM with a mocked game/SDK. Live Bondage Club behavior is not tested by these commands. Report it as **NOT TESTED** unless actually observed in the live game.

## Documentation and project memory

After substantial work:

- Update `PROGRESS.md` with the new task record.
- Update `AI_STATE.txt` if architecture, state or agent guidance changed. Keep historical sections and update the current section honestly.
- Update relevant files in `Documentation/`.
- Record decisions, interfaces, dependencies, test results, known limits and the verification boundary.

Do not duplicate stale information across documents. A source file existing does not mean a feature is complete. Completion means it is wired into the real application and validated.

## Required final report

Every substantial task ends with these sections:

1. **Summary** — what was requested and what was done.
2. **Agent activity** — number of real agents launched, their responsibilities, which completed, and what needed extra coordination.
3. **Files changed** — important modified and created files.
4. **Architecture** — significant decisions and interfaces.
5. **Testing** — exact commands and actual results, split into Passed / Failed / Not run / Blocked.
6. **Git** — current branch, commit hash, confirmation that the push succeeded, confirmation that remote `main` contains the commit (or the exact blocker), and whether `main` changed.
7. **Remaining work** — honest list of open problems.

Never fabricate agent activity, test results, commits or deployment status.

## How this file is activated in Freebuff Desktop

- Root `AGENTS.md` is Freebuff's official persistent project-instruction file (limit 64,000 characters).
- Desktop keeps project instructions OFF by default. The user must enable the project-instructions setting in Settings for this file to load automatically.
- For a critical task, including "Follow AGENTS.md" in the prompt adds reliability.
- Do not create invented `.freebuff` config files. Project skills in `.agents/skills/<name>/SKILL.md` are optional on-demand procedures and do not replace this file.
