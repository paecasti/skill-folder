# PluginSkills solution proposal for VS Code

Proposed design · December 6, 2026 · Pending implementation at the time of writing

## Problem

A user can find a useful skill today and need it months later. Installing it globally makes agents consider it in unrelated projects. Saving a link still requires remembering the name or repository. PluginSkills lets users save favorites in a VS Code library, find them by what they do, and install them in the project that needs them.

A skill is a directory with instructions in `SKILL.md` and optional supporting files. The library is personal and persists across projects. Each source tells the extension where to read the files, and categories help users find the skill. An installation records which project received a copy. Users can reorganize the library while preserving the original files and their copies in projects. The [specification](SPEC.md) contains the product requirements and acceptance tests.

## First workflow to support

1. From **My Library → Add Skill → Link Local Folder**, Ana selects the prototype `C:\Prototypes\review-forms`. The extension saves a reference and reads the description. Library files and metadata stay private to the extension.
2. Ana classifies the skill under **Testing → Web** and **Accessibility**. Clicking **Edit** in either folder opens the same original `SKILL.md` in VS Code.
3. Days later, with the `web-store` project open, Ana searches for “forms” and clicks **Install**. She sees the destination `web-store/.agents/skills/review-forms/`. The extension copies the saved version with its resources. Both entries show **Installed** for that project.
4. When finished, Ana clicks **Remove from Project**. The original remains available in both categories, and installations in other projects stay in place. The agent picks up the removal the next time it scans that path.

## Proposed interface

Implement a TypeScript extension with an Activity Bar container and two native VS Code tree views. **My Library** shows the personal library with or without a project open. It supports search by title or description along with creation, linking, and classification. **In This Project** identifies the active root and its managed installations. In a multi-root workspace, the user selects the destination before writing. See the [sidebar mockup](SPEC.md#sidebar-mockup).

In the context menu for each favorite, **Also Add to…** adds a second appearance and **Move to…** moves the selected one. **Remove from This Folder** removes that membership. A favorite with no categories appears at the library root. **Delete from Library** and **Remove from Project** use separate labels because each affects a different object.

## File sources and ownership

| How the skill is added | Where installable content lives | What the user can do |
| --- | --- | --- |
| **Link Local Folder** | The original selected folder. The library stores its path and a searchable description. | Continue developing the prototype with existing tools. The next installation reads the files saved at that time. If the folder moves, **Relink Folder** preserves its identity and categories. Deleting the favorite preserves the original files. |
| **Create Locally** | The extension's private storage, with a `SKILL.md` template editable in VS Code. | Start a draft without a repository, account, or connection, and close the editor with unfinished work. **Install** becomes available once the skill meets the specification. |
| **Import from GitHub** | A local copy of the selected folder associated with a repository, path, and resolved revision. | Choose which skill to save and where to categorize it. After downloading, search for and install it offline. Retry interrupted downloads. |

The extension keeps the catalog outside agent discovery paths. Searching, organizing, and opening favorites are VS Code operations. If a linked folder is already on an agent's discovery path, it remains visible through its original location.

## Proposed data model

Use the extension's private local storage to share a catalog across windows in the same VS Code profile. Keep installed skill files in the selected project. The relationships below apply regardless of the chosen storage format.

| Entity | Data and purpose |
| --- | --- |
| Folder | ID, name, and parent folder. Moving or renaming branches leaves physical files in place. |
| Skill | Stable ID, display title, description, installation name, and source. The source identifies the directory to read according to the rules above. |
| Membership | Unique folder and skill pair. A favorite can appear in multiple branches with a single original. |
| Installation | Canonical project root, destination directory, skill ID, title, and fingerprint of the published files. The root and destination identify an installation. Retaining the record allows removal after the favorite is deleted. |

Compute the fingerprint from relative paths and file contents to detect additions, edits, and deletions. Preserve catalog changes made from different windows when writing the index. Recheck the filesystem when reopening or refreshing a view before displaying installation state.

## Installation and removal

When publishing, record the directory's filesystem identity along with its canonical path and file fingerprint. For the local prototype, use the directory's volume and file IDs when the operating system reliably provides them. Editing files can change the fingerprint while preserving the directory identity. If the directory changes identity or its identity cannot be verified, apply the specification's **Destination conflict** rule. Test with distinct directories containing identical files before enabling removal.

- **Install.** Resolve the source and destination, validate the skill, and show the final location. The proposed destination is `.agents/skills/<name>/` and is configurable per project. Verify that it is inside the selected root and separate from the source. Show **Destination occupied** if an unrelated folder occupies it. Stage and verify the complete copy before publishing and recording it. Coordinate simultaneous operations for the same destination and reconcile interruptions before retrying.
- **Edit.** Open the original for that source type. Installed copies retain the version they received. If the source changes, show **Library version updated**. If the installed copy changes, give **Modified in project** priority.
- **Remove.** Verify that the directory still matches the installation record. If its fingerprint matches, remove the copy and update every appearance. If it contains changes, offer **Cancel** or **Back Up and Remove…**. Verify the backup outside skill discovery paths before removal. Keep the project files if verification fails. If a link or an unrelated folder has replaced the destination, resolve the conflict first.

## Delivery and verification sequence

1. **Local prototype.** Implement the persistent tree, linked folders, multiple categories, search, installation, and removal. Use two windows and two projects. Install from **Testing**, check the state from **Accessibility**, remove from one project, and verify that the other installation and the original remain available.
2. **Complete the first release.** Add draft creation and GitHub imports to the same tree. Test an incomplete prototype that is finished later and a remote skill that is installed after disconnecting. Check destination conflicts, relinking moved sources, and removing copies with local edits.

The order lets users evaluate early whether the library helps them find saved skills. GitHub imports are part of the first release. Manual ordering, drag and drop, cross-device sync, and remote environments are deferred. The [acceptance criteria](SPEC.md#acceptance-criteria) determine when the release is complete.
