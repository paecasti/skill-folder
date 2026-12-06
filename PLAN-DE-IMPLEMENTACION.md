# PluginSkills implementation plan

**Starting point, December 6, 2026.** At the time of planning, the project consisted of documentation and all implementation stages were pending. The [specification](SPEC.md) defines the behavior to verify. The [solution proposal](PROPUESTA-DE-SOLUCION.md) explains the design decisions.

The first milestone lets someone save a reference to a local prototype, find it in two library folders, and install or remove it from the open project. Saving writes to the personal library. **Install** publishes a copy to an agent discovery path. The second milestone completes v1 with local drafts and GitHub imports.

## Sequence

| Stage | Depends on | Observable result |
| --- | --- | --- |
| 1. Extension and test environment | Starting point | VS Code opens both trees, including without a project. |
| 2. Local reference library | 1 | A local skill can be found and edited from multiple categories. |
| 3. Per-project installation | 2 | An explicit action installs a complete copy in the selected root. |
| 4. Removal and prototype validation | 3 | An installation can be removed while preserving the original and user edits. |
| 5. Local drafts | 4 | A skill can be created, resumed, and installed without a repository or a connection. |
| 6. GitHub imports | 4 | An imported skill can later be installed offline. |
| 7. v1 validation | 5 and 6 | Product criteria are verified from a clean installation. |

### 1. Set up the extension and test environment

- Create the TypeScript project for desktop VS Code with a manifest, build, and development window launch configuration. Register a sidebar container for **My Library** and **In This Project**.
- Prepare a test profile, two temporary projects A and B, and a prototype folder outside their discovery paths. Include a valid `SKILL.md` and a supporting file with recognizable content. Use both projects as roots in a single workspace as well.
- **Completion.** Open the extension with and without a project. Both views explain their empty states. With no project open, the library remains available and the project action can open a folder. Opening the views leaves skill directories absent in A, B, and global agent locations.

### 2. Build the local reference library

- Store folders with their parents, skills with stable IDs, and unique memberships in the profile's private storage. Coordinate writes across windows. Store the source path once per skill.
- Implement **Link Local Folder**, **Edit**, and **Relink Folder**. Read the name and description from `SKILL.md` and allow an incomplete prototype to be saved. If the source moves, preserve the entry and let the user select its new location.
- Implement subfolders, renaming, search by title or description with folder context, alphabetical ordering, and keyboard navigation. **Also Add to…** adds a membership. **Move to…** moves only the selected appearance. Prevent cycles in the tree.
- **Remove from This Folder** removes one appearance. When the final membership is removed, show the favorite at the library root. Apply the same rule to skills in a deleted category. **Delete from Library** preserves the original files when deleting a local reference.
- **Completion.** Link the prototype under **Testing → Web** and **Accessibility**, edit it from either folder, and find it again by description after a restart. Move the source and relink it while keeping both categories. Verify that two windows using the same profile keep their changes and that saving keeps the skill in the library alone.

### 3. Install and recognize the project copy

- Resolve the selected root and configured relative path, defaulting to `.agents/skills/<name>/`. Show the destination before copying. Validate the manifest, resources, path containment, and separation between source and destination. Copy scripts as files.
- Prepare the complete directory in a temporary location outside agent discovery paths. Coordinate operations by destination, publish without overwriting existing files, and record the root, destination, skill ID, title, published directory identity, and content fingerprint. Support recovery if the editor stops between publishing and recording the copy.
- Verify that the local filesystem allows an edited directory to be distinguished from a replacement with identical bytes. Use that check for **Installed**, **Library version updated**, **Modified in project**, and **Destination conflict**. Show **Destination occupied** when another installation or an unrecorded folder occupies the path.
- **Completion.** Install from one category and inspect the status in the other. Verify the supporting file in A and the independence of B. Repeat with a configured path and with two roots in one window. Simulate cancellation and a write failure, then retry simultaneously from two windows. One complete installation and one record should remain.

### 4. Remove installations and validate the local prototype

- Implement **Remove from Project** in both trees. Verify the directory identity and fingerprint before touching the installation. Preserve unrelated directories and directories whose identity cannot be verified. If the managed copy contains changes, offer **Cancel** or **Back Up and Remove…**. Create and verify a backup in a separate location before removing the copy.
- Keep enough information to remove a copy from **In This Project** after the source or favorite is gone. Recognize external deletions on refresh. Reflect removal in every category for the selected root.
- **First milestone.** From two windows, install in A and B, modify the copy in A, cancel removal, and then repeat it with a backup. Verify the edits in the backup, the original in the library, and the untouched installation in B. Repeat with a replacement folder containing identical files and confirm that the extension preserves it. Complete the agent discovery test from stage 7 before signing off on the prototype.

### 5. Create and resume local drafts

- Add **Create Locally**. Create the content in a private folder managed by the extension, open an editable template, and allow supporting resources. Reuse categories, search, and installation from earlier stages.
- Show **Draft** and identify what is missing for installation. When deleting managed content, display the affected folder and ask for confirmation. Keep the records of previously installed copies.
- **Completion.** With no project or connection, create an unfinished skill, restart, and resume it from a different category. Complete it, open A, and install it with its supporting file. Delete the favorite, then remove the installation from the project view.

### 6. Import skills from GitHub

- Accept a public repository or folder URL. If there are multiple `SKILL.md` files, present the choices. Show the name, description, and source before saving. Resolve a specific revision so the manifest and resources come from the same version.
- Download the selected folder to a temporary location, validate its contents, and store a private copy with repository, path, and revision. Add it to the catalog after the download completes. After an interruption, users can retry without incomplete favorites appearing.
- **Completion.** Import skills from two repositories into the same category, including one chosen from a repository with several skills. Disconnect the network, restart VS Code, and install one of them in B. Verify its resources and recorded provenance.

### 7. Validate the first release

- **Logic tests.** Cover multiple memberships, moves in the tree, draft and installation states, and which status takes precedence when both the original and the copy change.
- **Filesystem integration tests.** Use temporary directories to reproduce substitutions, overlaps, links outside the root, occupied destinations, insufficient space or write failures, interruptions, and concurrent writes. Check source, destination, and backup contents after each case.
- **VS Code test.** Open the extension in a clean profile and repeat both milestone workflows using the sidebar and keyboard. Compare each row of the [acceptance criteria](SPEC.md#acceptance-criteria) with the observed result.
- **Agent discovery test.** Use a uniquely named skill and an agent with an observable catalog. Record the client, version, discovery path, and exact command or view. In a fresh session for each observation, check the sequence **absent at first → absent after saving and searching → present after installation → absent after removal**.
- **v1 sign-off.** Record the test and result for each criterion. Identify pending criteria before declaring the release complete. Marketplace publication, syncing across computers, automatic updates to installed copies, and remote environments are outside this plan.
