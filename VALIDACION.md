# PluginSkills validation

## Source validation on 2026-12-12

The checks below ran from an archive of [`ab2473d7f4c763554e7234eec4c8986e8326e0de`](https://github.com/paecasti/skill-folder/tree/ab2473d7f4c763554e7234eec4c8986e8326e0de) on Windows 10 x64, build 19045, with Node.js 22.19.0 and npm 11.15.0. `npm ci --offline` installed the locked dependencies from the local npm cache.

| Check | Result |
| --- | --- |
| `npm test` | Build succeeded and all 44 tests passed. |
| `python -B test/test_codex_auto_merge.py -q` | All 26 workflow tests passed with Python 3.10.11 and mocked GitHub and Git calls. |
| VS Code 1.150.0 development host | The isolated smoke test passed with zero, one and two workspace roots. It activated PluginSkills, opened both views and checked command registration. The views left the project skill directories absent. |
| VS Code 1.150.0 library backup | Export and restore passed in separate isolated development profiles using the contributed commands and scripted picker responses. |
| Codex CLI 0.175.0 | The skill was absent before saving, absent after saving, visible after installation in `.agents/skills/`, and absent after withdrawal. |

## Published v0.1.0 VSIX on Windows

[PR #41](https://github.com/paecasti/skill-folder/pull/41) recorded 44 passing source tests at `2c9a1d7`. It built `pluginskills-0.1.0.vsix` with Node.js 22, VSCE 4.1.1 and the packaging metadata introduced in that PR. It installed `pluginskills.pluginskills@0.1.0` in a clean VS Code 1.149.0 profile. In that profile, the reviewer filed one favorite in two folders, installed it to the default project target, and removed the project copy. The installed manifest matched the original byte for byte. Withdrawal cleared the installed copy and its record, and preserved both memberships and the original bytes.

On 2026-12-12, the VSIX downloaded from the [public release](https://github.com/paecasti/skill-folder/releases/tag/v0.1.0) had SHA-256 `c8ff12517e9b4279424c4ea35b190e67f248dba7902f16b4dcb0fca3d28556fb`, matching the package tested in #41. The downloaded file also installed as `pluginskills.pluginskills@0.1.0` in a fresh Windows VS Code 1.150.0 profile using the command from the [public installation guide](https://github.com/paecasti/skill-folder/pull/49).

## Earlier validation

The earlier Windows report recorded 14 passing source tests and a live GitHub import of `doc-coauthoring`. It did not record the exact source test revision or date. The user also confirmed creating a draft, finding it by description, editing an installed copy, backing it up before removal, and creating a top-level folder with another folder selected. The original environment reported `spawn EPERM` for the VS Code 1.147.0 development host and an access error at startup for Codex CLI 0.174.0. [Earlier report](https://github.com/paecasti/skill-folder/blob/2c9a1d70a74c2c1c173638de152de304bdad03e0/VALIDACION.md) · [Skill used for the live import](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/doc-coauthoring)

## Specification criteria

| Criterion | Result |
| --- | --- |
| Keep imports in the same category after restarting VS Code | Catalog persistence and provenance were verified. The user imported one skill from the sidebar. The workflow with two repositories and a VS Code restart remains to be checked. |
| Save a favorite without writing to the project and install it with its resources | Verified on disk for linked folders and drafts. |
| Keep library entries out of the agent's skill catalog | Codex CLI 0.175.0 showed the skill only while it was installed under `.agents/skills/`. |
| Create, save, and resume a draft without Git or a network connection | Verified by reopening the catalog, completing the draft, and installing it with a supporting file. |
| Classify a skill in two folders and show the installation in both | Verified in the catalog tests and in the Windows walkthrough with the published v0.1.0 VSIX. |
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

## Reproduce the application tests

Install the locked dependencies with `npm ci` and build with `npm run build`. Run the following commands from the repository root in PowerShell. [VS Code extension testing](https://code.visualstudio.com/api/working-with-extensions/testing-extension)

```powershell
$pluginRoot = (Get-Location).Path
$pluginTest = Join-Path $pluginRoot ('.vscode-test/smoke-' + [guid]::NewGuid())
New-Item -ItemType Directory -Force $pluginTest | Out-Null
code --user-data-dir (Join-Path $pluginTest 'profile') `
  --extensions-dir (Join-Path $pluginTest 'extensions') `
  --disable-extensions --disable-workspace-trust --disable-telemetry `
  --extensionDevelopmentPath $pluginRoot `
  --extensionTestsPath (Join-Path $pluginRoot 'test/vscode-smoke.js') --wait
```

The same test accepts a temporary folder or a `.code-workspace` file as an additional argument. It writes `smoke-0.json`, `smoke-1.json`, or `smoke-2.json` inside `.vscode-test`, based on the number of workspace roots.

The library backup round trip runs the contributed commands in two isolated development hosts with scripted picker responses. After building, run the following in PowerShell. Each phase writes its VS Code version to a pass marker in the test folder.

```powershell
$pluginRoot = (Get-Location).Path
$trial = Join-Path $pluginRoot ('.vscode-test/backup-' + [guid]::NewGuid())
$project = Join-Path $trial 'project'
New-Item -ItemType Directory -Force $project | Out-Null
$env:PLUGINSKILLS_BACKUP_TEST_ROOT = $trial
foreach ($phase in 'export', 'restore') {
  $env:PLUGINSKILLS_BACKUP_TEST_PHASE = $phase
  code $project --user-data-dir (Join-Path $trial "$phase-profile") `
    --extensions-dir (Join-Path $trial 'extensions') `
    --disable-extensions --disable-workspace-trust --disable-telemetry `
    --extensionDevelopmentPath $pluginRoot `
    --extensionTestsPath (Join-Path $pluginRoot 'test/vscode-library-backup.js') --wait
  if ($LASTEXITCODE -ne 0 -or !(Test-Path (Join-Path $trial "$phase-passed.txt"))) {
    throw "VS Code library backup test failed during $phase."
  }
}
```

With Codex CLI on `PATH`, run `node test/codex-visibility.js` and check `.vscode-test/discovery-result.json`. The test runs `codex debug prompt-input` in four fresh processes and looks for a unique name in the model inputs. The expected sequence is **absent at first → absent after saving → present after installation → absent after removal**.

Keyboard navigation, switching between two real windows, and the interactive multi-root picker remain to be verified. The discovery result covers Codex CLI on Windows with the default target. Agent discovery in VS Code Chat, Claude Code, and GitHub Copilot, and the packaged workflows on Linux and macOS, remain unverified here.

## Codex approval and squash auto-merge

Run `python -B test/test_codex_auto_merge.py -v` from the repository root. The tests execute the workflow's inline script with mocked `gh` and `git` commands. They cover publication before the request with the exact SHA, a request that waits on GitHub, stale cancellation, invalid or changed reviews and PRs, ruleset verification, branch cleanup, and errors in each phase.

Read-only inspection after the [failed approval run](https://github.com/paecasti/skill-folder/actions/runs/47881773688) confirmed that GitHub allows auto-merge, squash merges, and automatic head-branch deletion. The public branch API showed that ruleset `28953406` requires `codex-approval` from GitHub Actions on `main`. An authenticated operator confirmed that its bypass list was empty. Validation used mocks for all merge requests.

Before rollout, the repository owner must verify these prerequisites.

- GitHub allows auto-merge and squash merges in the repository. The workflow requires a destination without a merge queue because the producer reports the PR HEAD. GitHub may require checks on a test merge commit. In that case an absent trusted result blocks the merge. [Required status checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)
- An active ruleset on `main` requires the per-commit `codex-approval` context from GitHub Actions (app ID `15368`) and has an empty bypass list. When REST omits `bypass_actors`, the workflow uses the same `GITHUB_TOKEN` to read `bypassActors.totalCount` through GraphQL. It requires an explicit integer zero and matching identities for the active ruleset. A reported bypass, a missing count, or an error blocks the request and preserves the published review status. [Ruleset REST API](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset) · [Ruleset GraphQL schema](https://docs.github.com/en/graphql/reference/repos#repositoryruleset)
- Set the repository Actions variable `CODEX_APPROVAL_EXCLUSIVE_PRODUCER=true` only after verifying that the trusted base workflow is the exclusive source of satisfying `codex-approval` results on eligible commits. The app ID identifies GitHub Actions, and rulesets do not distinguish individual workflows with the same check name. Account for workflows, actors, and tokens that can report against those commits. The variable records that verification, and the workflow checks the ruleset separately on each request. [Ruleset check names](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules#troubleshooting-required-status-checks)

The CLI SHA match guards the request. GitHub's required check protects the effective commit while the request is pending. Keep the ruleset and producer controls in effect for that entire period. Cancel pending auto-merge before weakening those controls or retargeting a PR outside the protected branch. GitHub owns the decision to merge.

The sandbox test added and removed a bypass on a disabled ruleset, with all other rule fields held fixed. An authenticated workflow using its built-in `GITHUB_TOKEN` saw REST omit the bypass list and GraphQL report counts of zero, one, and zero. All merge requests in the regression tests were mocked.

### Source branch cleanup

GitHub Actions merged [#26](https://github.com/paecasti/skill-folder/pull/26) and [#30](https://github.com/paecasti/skill-folder/pull/30) and left their source branches intact while automatic branch deletion was enabled. After the merge request succeeds, the workflow checks GitHub for a confirmed merge of the reviewed SHA. If GitHub still shows a pending merge, the native setting handles eventual cleanup.

The fallback respects the repository's automatic branch deletion setting. It checks that the source is an unprotected branch in the same repository, remains on the reviewed SHA, and is neither the default branch nor a head or base of an open PR visible to the token. A Git push from an empty bare repository uses an explicit SHA lease to prevent deletion if the ref moves. GitHub still enforces its rules on the deletion. The open-PR and settings checks are a snapshot taken before the push. A cleanup error leaves the published commit status intact. [Git push leases](https://git-scm.com/docs/git-push)

Read-only queries against #29 and #30 verified the cases with an absent source ref and a surviving source ref. A local test with an empty bare client and separate bare remote confirmed that Git rejects deletion with a stale SHA and accepts deletion with the current SHA. No GitHub branch was deleted during validation.
