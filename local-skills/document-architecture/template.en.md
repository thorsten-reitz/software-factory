# Architecture: <Project name>

**As of:** commit `<short hash>` on `<default branch>`, YYYY-MM-DD

This document describes the system as it is on the default branch, not plans. It stays at about 300 lines; a topic that needs more room gets its own file under `docs/` and a link. Decisions that bind later features are in [decisions/](decisions/); decisions of a single feature are in its `design.md`. Maintained with `/document-architecture`: running it again checks this document against the code.

## 1. Context

_What this is, in two or three sentences. Who uses it (users, operators, other systems)._

```mermaid
flowchart LR
  user["<User role>"] --> system["<Project name>"]
  system --> neighbour["<Neighbouring system>"]
```

| Neighbour | Relation | Repo / link |
|---|---|---|
| _<system or repo>_ | _uses us for … / we use it for …_ | _<link>_ |

## 2. Building blocks

```mermaid
flowchart TD
  a["<Block A>"] --> b["<Block B>"]
```

An arrow means "may depend on". A dependency that is not drawn is not allowed.

| Building block | Path | Responsible for | Public part | May depend on |
|---|---|---|---|---|
| _<name>_ | `<path>/` | _<one sentence>_ | _`index.ts`, `api` package, routes …_ | _<blocks>_ |

**Rules:**
- _Other blocks use only the public part of a block._
- _e.g. only `<block>` accesses the database._

## 3. Key flows

### 3.1 _<Flow name>_

_Trigger and result in one sentence. Files on the way: `<file>`, `<file>`._

```mermaid
sequenceDiagram
  participant u as <User>
  participant a as <Block A>
  participant b as <Block B>
  u->>a: <action>
  a->>b: <call>
  b-->>a: <result>
```

_2–4 flows, each with a diagram._

## 4. Data and state

| What | Where | Owner (writes) | Read by |
|---|---|---|---|
| _<data>_ | _<table / volume / file / browser storage>_ | _<block>_ | _<blocks>_ |

_Backup and restore: see [operations.md](operations.md)._

## 5. Interfaces

### Provided

| Interface | Kind | For whom | Defined in |
|---|---|---|---|
| _<name>_ | _HTTP API / CLI / library API / event / file format / health endpoint_ | _<other repos, users, operators>_ | `<file>` |

### Consumed

| Interface | Kind | Used by | What for |
|---|---|---|---|
| _<name>_ | _library / service / API_ | _<block>_ | _<purpose>_ |

## 6. Cross-cutting

- **Errors:** _how errors are reported and handled, e.g. one error format for the API_
- **Logging:** _library, format, where logs go_
- **Security:** _authentication, authorization, where secrets come from_
- **Configuration:** _environment variables, files, defaults_
- **Testing:** _test levels, frameworks, what CI runs_

## 7. Deployment

See [operations.md](operations.md). _Without that file: two to five lines on how it is built and run._

## 8. Decisions

| Record | Decision | Status |
|---|---|---|
| [_<ID>-<slug>_](decisions/<ID>-<slug>.md) | _<one sentence>_ | in force |

_Stack choices: [stack.md](stack.md). Operations choices: [operations.md](operations.md)._

## 9. Known debt

| Debt or risk | Where | Why accepted | Since |
|---|---|---|---|
| _<what>_ | `<files>` | _<reason>_ | _<feature or date>_ |
