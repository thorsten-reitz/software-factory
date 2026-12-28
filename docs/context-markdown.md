# Link Common Context documents

Keep decisions, requirements and evidence in ordinary UTF-8 Markdown in a [watched directory](context-watches.md). The notebook uses the first level-one heading as its title, falling back to the relative file path. Search matches literal text without regard to case in the body, directory, repository name and document kind. Search and the relationship graph use the same inspected revisions.

## Example

In the organisation source, link each key result to the workspace IDs of the offerings that explicitly contribute. Put one key result in each document so that the relationship is unambiguous.

```markdown
---
kind: okr
owner: Delivery team
---
# KR 1 · Publish the road checks

[Open Fitness Framework](offering:off) contributes the
[check definitions](context:handbook/checks.md).
```

In the offering source with catalogue key `handbook`, put the proposed decision in `decisions/connectivity.md`. Keep the approved decision in `decisions/geometry.md`.

```markdown
---
kind: decision
state: draft
owner: Roads team
classification: internal
changed: 2026-12-15
supersedes: geometry.md
---
# Check connected components

Matching endpoints alone does not establish network connectivity.
[Existing checks](../checks.md) explain which examples were inspected.
```

The draft links to the earlier decision. Its declaration leaves the earlier document’s state intact. A reviewer must decide whether to change either state through a reviewed change. Classification labels help reviewers notice a possible change in handling. They confer no access rights and have no effect on policy.

## Authoring rules

The header is optional. Start and end it with a line containing just `---`. Use at most 31 lines between them, one lowercase key and a plain unquoted value per line. Keep each value within 511 characters. Repeated fields are ignored.

| Field | Supported values |
| --- | --- |
| `kind` | `mission`, `values`, `okr`, `decision`, `requirement`, `evidence` or `document` (default) |
| `state` | `approved`, `draft`, `superseded` or `unknown` (default) |
| `owner`, `classification` | Display text |
| `changed` | Optional date in `YYYY-MM-DD` format. The browser tree prefers the latest commit date for the file at the pinned revision when available. |
| `supersedes` | One relative or cross-source document target |

Use inline Markdown links. Paths are case sensitive. Use `[Example](<Road checks.md>)` for names with spaces. A fragment on a document link resolves to the document. Local links may go up a directory within the watch. A link such as `context:handbook/checks.md` uses the catalogue key and a path relative to that watch’s directory. `offering:off` uses a workspace offering ID. These two forms are notebook conventions. Relative links also work in the repository.

Only visible targets become relationships. A missing target and a target outside the reader’s scope both appear as unresolved in the edit preview. Never put confidential details in a shared link label or path. Ordinary web links, email links, images, page anchors and code samples are outside the graph. The preview checks document references only. Projects and their offerings come from the current workspace map. Work counts never determine contribution or progress.

## Coverage

The pilot reads up to 16 Markdown files per watch and 64 per request in catalogue order. GitHub discovery prioritises `README.md` and then sorts by relative path. Use short link labels (up to 256 characters), targets up to 512 characters and at most 128 inline links per document. Search accepts up to 128 UTF-8 bytes. The same [path, size and permission checks](context-watches.md#operate-and-verify-the-watch) apply as for individual reads. Each source batch shares one read grant, an 8 MiB response budget and a 20-second deadline.

Partial coverage can mean a limit was reached, an unsupported document was encountered or a read failed. Narrow the watch to the relevant directory or use the exact path in the source reader. Absence from the notebook cannot establish that a document or a check does not exist. Every new search or open checks access again.
