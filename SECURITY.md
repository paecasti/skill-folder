# PluginSkills security review guide

Use this guide when reviewing code that crosses between the extension's private library, user-owned source folders, a project, GitHub, or VS Code Chat. Start from the action the person chose and identify which files or data that action authorizes the extension to affect. The [product specification](SPEC.md) defines the expected user-visible outcomes.

## Ownership boundaries

| Data | What the user authorized |
| --- | --- |
| Linked local source | Keep a reference and open the original for editing. Removing the favorite removes its reference. Check for other entries that depend on a directory before deleting managed content. |
| Draft or GitHub import | Keep editable files in extension-managed storage. Deletion requires confirmation identifying the directory and its contents. Browsing and searching stay private to the library. |
| Installed copy | Publish files to a destination inside the selected root on explicit install. Withdrawal applies to that recorded installation. Other roots, existing unrelated directories, and the source remain independent. |
| Backup | Create a new directory in the location the user chose. Keep it separate from source, destination, and skill discovery paths. Preserve existing files and verify the completed backup before withdrawing an edited installation. |

## Questions for the diff

- **Paths and identity.** Follow names from manifests, project settings, stored records, and remote file listings to the actual filesystem operation. Check containment using the resolved root and path components, including links and Windows junctions. Check again when publishing, moving, restoring, or deleting. A content fingerprint answers whether bytes changed. Withdrawal also needs evidence that the directory is the one the extension installed. When identity is uncertain, retain the directory and surface the conflict.
- **Cancellation and recovery.** Locate the point at which files become visible and the point at which the catalog records the operation. Trace a cancellation while waiting for the catalog lock, a write failure, and a restart between those points. Verify that retrying preserves user edits, produces at most one complete installation per destination, and only cleans up temporary directories owned by the operation.
- **Remote and local content.** Treat manifests, Markdown, scripts, and downloaded resources as data. Review URL validation and revision selection in `src/github.ts`. The selected skill's files should match the pinned revision, stay within its managed directory, and become available only after validation. Previewing, importing, and installing must leave bundled scripts unexecuted.
- **Workspace and chat.** The manifest declares support for untrusted workspaces. Review resource-scoped settings, command arguments, and the selected root at the point of use. Opening a project or displaying a tree grants no permission to publish the private catalog. An explicit Chat action should validate the selected installation and prepare an unsent invocation. Keep source contents, private paths, and credentials out of unrelated network requests or review evidence.

## Evidence for a finding

Use disposable directories and synthetic skills. For file operations, describe the initial ownership, the requested action, and the observed state of the source, destination, backup, and catalog afterward. The existing [installation tests](test/installations.test.ts), [GitHub tests](test/github.test.ts), and [catalog tests](test/library.test.ts) provide fixtures for these checks. Record platform-specific limitations when filesystem behavior matters. In shared review comments, use sanitized paths and minimal evidence that lets the maintainer evaluate impact.
