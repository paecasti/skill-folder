# PluginSkills code review guide

PluginSkills is a desktop VS Code extension for keeping a personal skill library across projects. Saving a favorite writes to the library. Installing it copies the skill into the selected project, where an agent can discover it. A skill can appear in several library folders while retaining one editable source.

## Branches and pull requests

For each new change, create a dedicated branch from the intended target branch. Commit and push the change on that branch, then open a pull request from it into the target branch. When addressing feedback on an existing pull request, check out its head branch and push the follow-up commits there so they appear in the same review.

## Reviewing a change

1. Read the PR or task, identify its target branch, and inspect the diff against that base. For a working-tree review, include staged and unstaged changes. Use the [specification](SPEC.md) to check expected behavior and the [solution proposal](PROPUESTA-DE-SOLUCION.md) for the reasoning behind it.
2. Follow the affected user action from its menu or command through the catalog to the files it reads or writes. Inspect callers and existing tests. For changes involving files, imports, chat, or stored installation records, use the [security review guide](SECURITY.md).
3. Report concrete findings in order of impact. For each one, give the file and line, the triggering condition, what a user would observe, and the expected result. If an existing issue describes the same cause and impact, reference its number. Call out separately what the review verified and which material checks remain unrun.

## Where to look

| Change | Trace it through | Check in particular |
| --- | --- | --- |
| Sidebar actions and project selection | `package.json`, `src/extension.js`, `src/library.js`, `src/project.js` | Command registration, menu visibility, and the action itself agree. The library works with zero roots or an unavailable root. In a multi-root window the displayed state and the write destination refer to the chosen project. |
| Classification and source ownership | `src/catalog.ts`, `src/managed.ts`, `src/manifest.ts` | Adding a second category preserves the skill ID. Removing its last membership puts it at the library root. Editing a linked skill opens its original. Older catalog entries and two windows editing the same catalog retain their data. |
| Installation, state, and withdrawal | `src/installations.ts`, `src/filesystem.ts` | Check the original, the selected project, and another project's copy independently. An edited copy, a replaced directory, and an unavailable source need different handling. A surviving installation can still be withdrawn after the favorite is deleted. |
| Import and chat | `src/github.ts`, `src/managed.ts`, `src/chat.ts` | An imported revision is usable offline. Cancellation before catalog commit leaves the library consistent. Opening Chat uses the selected installed manifest and leaves the invocation ready for the user to send. |

## Choosing verification

- From the repository root, `npm ci` installs the locked dependencies when needed. With Node.js 22 or later, `npm test` builds the extension and runs the automated suite. Use temporary projects and an isolated profile for checks that modify skills.
- For command wiring or tree behavior, use the VS Code smoke test and exercise the changed action in an Extension Development Host. The smoke test confirms activation and command availability. A claim about a picker, confirmation dialog, or category appearing in both places needs a check of that interaction.
- For agent visibility, build first and run `node test/codex-visibility.js` with the local Codex CLI available. Its four observations cover before saving, after saving, after installing, and after withdrawal. Record the client and platform for integration results. [Test instructions and evidence](VALIDACION.md)
