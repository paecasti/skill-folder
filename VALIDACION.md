# PluginSkills validation

Running `npm test` on Windows compiled the extension and passed 14 tests. A live GitHub API check located a skill folder, read its manifest, saved the revision, and installed the saved copy from the local catalog. [Skill used for the live import](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/doc-coauthoring)

The user confirmed the manual workflow in VS Code with a local project. They created and completed a draft, found it by description, installed it, and opened the copy in Explorer to edit it. They then backed up and removed the copy from PluginSkills.

The user also confirmed the import of `doc-coauthoring` through **My Library → Add Skill → Import from GitHub** using the revision linked above. They confirmed that the toolbar's **New Folder** action creates a top-level folder even with another folder selected.

## Specification criteria

| Criterion | Result |
| --- | --- |
| Keep imports in the same category after restarting VS Code | Catalog persistence and provenance were verified. The user imported one skill from the sidebar. The workflow with two repositories and a VS Code restart remains to be checked. |
| Save a favorite without writing to the project and install it with its resources | Verified on disk for linked folders and drafts. |
| Keep library entries out of the agent's skill catalog | The extension uses VS Code's private storage. The full sequence still needs to be checked in the agent client. |
| Create, save, and resume a draft without Git or a network connection | Verified by reopening the catalog, completing the draft, and installing it with a supporting file. |
| Classify a skill in two folders and show the installation in both | Unique memberships and installation state by skill ID and project root were verified. Both appearances still need to be checked in the interface. |
| Remove one appearance and return the last one to the library root | Verified in the catalog. |
| Switch between projects A and B and keep the same library | Independent installations and the shared catalog were verified. Switching between real windows remains to be checked. |
| Choose a root in a multi-root workspace | Writing to different roots with configured paths was verified. The VS Code picker remains to be checked. |
| Move a favorite after installing it | The catalog stores folder membership and installation records separately. The tree workflow remains to be checked. |
| Keep occupied destinations and edited copies intact | Verified on disk, including an occupied destination with an empty folder. |
| Install the latest saved source and its resources | Verified by copying the skill and comparing it with the edited original. |
| Relink a moved source while preserving its identity | Implemented with the same ID and folder memberships. The tree workflow remains to be checked. |
| Remove only from A after installing in B as well | Verified on disk. B and the original remained available. |
| Verify a backup before removing an edited copy | Verified on disk and confirmed in the manual VS Code workflow. The cancellation dialog remains to be checked. |
| Install an import offline | Verified with a simulated server that was disabled after the revision was saved. |
| Confirm deletion of managed content and preserve a linked source | Deleting a draft and later removing its installed copy were verified separately. Confirmation and cancellation in VS Code remain to be checked. |
| Detect a replacement folder containing identical files | Verified with two directories with identical fingerprints and distinct identities. Both directories remained available after the attempted removal. |
| Remove an installation after deleting the favorite | Verified using the installation record. |
| Detect when an installed copy is deleted outside the extension | Verified by inspecting the path again. |
| Give changes to the installed copy priority over source edits | The **Library version updated** and **Modified in project** states were verified. |
| Cancel, encounter a write error, and retry concurrently | Verified. One complete copy and one record remained. Recovery from simulated interruptions during installation and removal was also verified. |

## Application tests

**VS Code 1.147.0.** The smoke test activates the extension, opens both views, checks its commands, and checks that opening a view leaves `.agents/skills/` absent. The development environment rejected the extension host launch with `spawn EPERM`. Run this isolated-profile test from the repository root in a regular PowerShell window. [VS Code extension testing](https://code.visualstudio.com/api/working-with-extensions/testing-extension)

```powershell
$pluginRoot = (Get-Location).Path
$pluginTest = Join-Path $pluginRoot '.vscode-test'
New-Item -ItemType Directory -Force $pluginTest | Out-Null
code --user-data-dir (Join-Path $pluginTest 'profile') `
  --extensions-dir (Join-Path $pluginTest 'extensions') `
  --disable-extensions --disable-workspace-trust `
  --extensionDevelopmentPath $pluginRoot `
  --extensionTestsPath (Join-Path $pluginRoot 'test/vscode-smoke.js') --wait
```

The same test accepts a temporary folder or a `.code-workspace` file as an additional argument. It writes `smoke-0.json`, `smoke-1.json`, or `smoke-2.json` inside `.vscode-test`, based on the number of workspace roots.

**Codex CLI 0.174.0.** The discovery test runs `codex debug prompt-input` in four fresh processes and looks for a unique name in the model inputs. The expected sequence is **absent at first → absent after saving → present after installation → absent after removal**. The client returned an access error at startup in this environment. After building, run `node test/codex-visibility.js` and check `.vscode-test/discovery-result.json`.

Keyboard navigation, switching between two real windows, and the agent's observable catalog remain to be verified before v1 validation is complete.
