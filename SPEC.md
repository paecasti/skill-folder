# PluginSkills for Visual Studio Code

Product specification · Draft v0.4 · December 6, 2026

At the time of this draft, the project contained the specification and the solution proposal. The prototype, extension, and tests were planned. The workflows below describe the expected behavior.

PluginSkills is a proposed extension for desktop VS Code. A *skill* is a folder with a `SKILL.md` file that describes a task for an agent and can include supporting resources. This document defines the expected experience and how to verify it. See the [solution proposal](PROPUESTA-DE-SOLUCION.md) for the technical design and implementation sequence.

## Problem and goal

Installing every interesting skill in a directory that an agent scans expands the catalog that the agent must consider. Saving a skill for later also costs time when users have to remember what it was called, where they found it, or which project contains a prototype. The library gives users a place to keep skills for later. Saving, editing, organizing, and browsing a skill stay within the extension. **Install** publishes a copy in the selected project. **Remove from Project** removes that copy from the directory the agent scans. The agent picks up either change the next time it scans for skills. An original already in a discovery path remains visible according to that path.

Users can organize a personal skill library in VS Code with folders and subfolders of their choice. When they open a project, they can browse that library and copy only the skill they need into the project without remembering its name, finding the repository again, or registering the skill globally.

## Main workflow

Ana saves two skills from different repositories under **Testing → Web**. On Monday, she opens one application, expands that folder, and installs **Playwright**. On Tuesday, she opens another application and finds the same library in the sidebar. **Playwright** offers **Install** again. The two projects keep independent copies.

Ana also creates **Review Forms** in VS Code while offline. She writes a draft, saves it under **Testing → Web**, and also adds it to **Accessibility**. Days later, she finds it by description, completes it, and installs it from either folder.

### Sidebar mockup

This example shows a project open. Actions in brackets represent buttons with accessible labels and tooltips.

```text
MY LIBRARY                          [New Folder] [Add Skill]
Search My Library…

▾ Testing
  ▾ Web
      Playwright                              [Install]
      Accessibility                           [Install]
      Review Forms                            [Draft]
  ▸ API
▾ Accessibility
    Review Forms                              [Draft]
▸ Documentation

IN THIS PROJECT · web-store
  Code Review                       [Remove from Project]
```

The library has its own view in the Activity Bar. Users can browse it with no project open. The lower view reflects the selected project folder. Choosing a skill shows its description, source, and installation name. Browsing the details and installing the skill are separate actions.

## First release requirements

| Area | Expected behavior |
| --- | --- |
| Persistent library | Store the catalog and managed content in the extension's local storage, outside agent discovery paths. Store a path reference for existing local folders. Keep the catalog private to the extension and keep skill names, descriptions, and instructions out of chat. The collection persists across VS Code restarts and project changes. |
| User-defined folders | Create top-level folders with **New Folder** and create nested folders with **New Subfolder**. Rename and move folders or skills from the context menu. All levels accept skills from different sources. Reject moves into descendants. |
| Multiple classifications | **Also Add to…** puts the same skill in another folder. **Move to…** moves only the selected appearance. Both actions keep a single editable source and prevent duplicate appearances within a folder. |
| Navigation | Show folders first, then skills, in alphabetical order within each level. Search filters by title, description, or private note and keeps every path of each match. The main actions work with a keyboard. |
| Private notes | Edit or clear one private note per favorite from any of its library folders. Store the note only in the local catalog. Canceling an edit preserves the previous note. |
| Create a local skill | Under **Add Skill → Create Locally**, enter a title and open a `SKILL.md` template in the editor. Save work as a draft and resume it from any folder where it appears. Users can add supporting files. This works without a repository, account, network connection, or open project. |
| Link a local folder | Under **Add Skill → Link Local Folder**, choose the original folder that contains `SKILL.md`. **Edit** opens it in its original location. Installation reads the files currently saved on disk. If the folder moves, **Relink Folder** preserves its categories and installation history. |
| Import from GitHub | Enter the URL of a public GitHub folder containing `SKILL.md`. Show its name, description, and source before saving. If the URL points to a repository with multiple skills, let the user choose which one to import. |
| Install in the project | Copy the entire skill folder, including its supporting resources. Show the project and destination path. Ask the user to choose a root in multi-root workspaces. With no project open, keep the library available and offer **Open Folder…**. |
| Remove from the project | Offer the action in the library tree and in **In This Project** for each managed installation. Removal affects the selected destination. The original, its categories, and installations in other projects stay available. |
| Recognize installations | Distinguish **Install**, **Installed**, and **Destination occupied**. The project view shows installations managed by the extension. If the user deletes a copy in Explorer, the view offers **Install** again after refresh. |
| Remove entries and delete skills | **Remove from This Folder** removes one appearance. When the last appearance is removed, the skill returns to the library root. Deleting a folder applies the same rule to its contents. **Delete from Library** deletes the skill and all its appearances after showing what will be deleted. For a linked local folder, deletion removes only the library reference. Installed copies stay in their projects and remain removable from **In This Project**. |

## Storage

- **Library.** Each folder has an ID and a parent folder. Each skill has a stable ID and one content folder. Folder membership is stored as a pair of folder and skill IDs. A skill without categories appears at the library root. The catalog stores its title, installation name, description, and source type. Locally created skills live in the extension's private storage. For linked folders, the catalog stores the path to the original. For GitHub imports, it keeps an offline copy of the imported revision.
- **Project.** From the prototype through the first release, the default destination is `.agents/skills/<installation-name>/`. A configurable relative path, such as `.claude/skills/`, supports other agents. For example, **Testing → Web → Playwright** can install to `.agents/skills/playwright/SKILL.md`. Library categories are independent of the file layout an agent expects.
- **Tracking.** The extension associates each installation with the project root, destination, library entry ID, display title, and fingerprint of the copied file tree. Removal works after the library entry or its source is gone. The record stays in the extension's local storage. The user's repository receives the skill files.

## Installation rules and edge cases

1. A skill created locally can be saved unfinished and reopened as a **Draft**. Installation requires a valid `SKILL.md` with a name, description, and instructions. The view offers **Edit** and shows what is missing. A linked prototype with incomplete metadata can also be saved as a draft. Validate GitHub imports before adding the copy to the library.
2. Verify that the resolved installation path stays within the selected root. Reject names with path separators, paths outside the root, and links that would cause reads or writes outside the permitted directory. Import and copy operations leave skill scripts unexecuted.
3. If the destination is free, stage the copy in a temporary folder and publish it when complete. Cancellation, running out of space, and parallel installations must leave at most one complete copy.
4. Show **Installed** when both the directory identity and its files match the record. Show **Destination conflict** if the identity differs or cannot be verified, even when the files are identical. If the identity matches and the user edited the copy, show **Modified in project** and preserve those edits. If another skill owns the destination or a directory already exists there without a record, show the conflicting path and keep its contents.
5. Calculate installation state per skill and project. Installing from one category updates every appearance. Editing the original from any appearance updates the library. Show **Library version updated** when the installed copy still matches its installation fingerprint and the source has changed. Project edits take precedence.
6. Renaming or moving a library folder changes its organization only. Renaming the visible title of a favorite preserves its installation name.
7. Before removal, check the installation record, resolved destination, and fingerprint of the copy. If files were added, edited, or deleted, offer **Cancel** or **Back Up and Remove…**. The backup must be outside skill discovery paths and must be verified before removing the copy. If an error occurs, keep the project content available. Preserve unrelated directories, substituted links, and linked sources. Reject installation when source and destination are the same or overlap.

## Acceptance criteria

### Protecting personal files

- When using **Delete from Library** on a completed skill, draft, or GitHub import, the confirmation identifies the managed folder to be deleted and includes its resources and edits. Canceling keeps everything. For a linked local folder, delete only the entry and its memberships.
- When removing a copy, check directory identity independently from changes to its files. If the extension cannot verify that the current directory is the managed installation, show **Destination conflict** and preserve the directory, even when its name or contents match the record.
- **Back Up and Remove…** creates a new backup folder inside the selected location. If the name is taken, offer another choice. The backup must be separate from the source and destination. Conflicts, cancellations, and copy errors preserve the installation and existing files at the backup location.

### Behavior tests

| Test | Observable result |
| --- | --- |
| Create **Testing → Web**, import two skills from different repositories there, and restart VS Code | Both stay under **Web**. The library is available without recalling the repository URLs or adding the repositories to the workspace. |
| Save a favorite with a reference file and open an empty project | Saving leaves the project and global agent directories untouched. **Install** copies both `SKILL.md` and the reference file to the expected destination. |
| With a standard agent setup and an empty project, save a uniquely named skill, search for it by description, and start a new agent session | The user can find it in the library. The agent lists it only after installation in a discovery path. |
| Create an incomplete prototype without Git or network access, close VS Code, and reopen it | The draft remains editable. Completing its instructions and metadata makes it installable with its supporting files. |
| Add one skill to **Testing → Web** and **Accessibility**, edit it from one, and install it from the other | Both open the same content and show **Installed** for that project. A single installation directory is created. |
| Remove one of those two appearances, then remove the last one | The first removal leaves the skill in the other folder. The second returns it to the library root. The installed copy stays available. |
| Install in project A and open project B | The personal library is the same. The skill is installed in A and available to install in B. |
| Open a two-root workspace and install in the second root | The interface identifies the target root and files appear only in that root. |
| Move a favorite to another category after installing it | The new path appears in the library. The installed copy remains at its original project path. |
| Try installing over an existing folder or an edited copy | The view identifies the conflict or modification. Existing files remain intact. |
| Link a prototype, edit the source, and install it for the first time | **Edit** opens the original. The project receives the latest saved version and its resources. |
| Move the source folder and relink it | **Source unavailable** appears until the new path is selected. Categories, identity, and previous installations are preserved. |
| Install in A and B and remove only from A | After refreshing, A offers **Install** and B shows **Installed**. The favorite and source remain available. |
| Edit or add files in an installed copy and try to remove it | Canceling keeps the folder. **Back Up and Remove…** preserves the complete edited copy at the selected location before removal. |
| Disconnect after importing from GitHub and install in a new project | The extension installs from the local copy. |

### Reproducible checks

To test visibility, use **Codex** with a local project root and the `.agents/skills/` destination. Record the client version and the exact command or view used to list available skills. Use a fresh session for each observation. Prepare a valid, uniquely named skill with the source outside every discovery path and with no global copies. Check that it is absent at first, absent after saving and searching, present after installation, and absent after removal. If the client has no observable listing, record that limitation and repeat with an integration that exposes the catalog and its configuration. A free-form model reply cannot establish which catalog the agent received.

| Test | Observable result |
| --- | --- |
| Move the installation out of the destination and replace it with a different directory containing identical files | Refresh shows **Destination conflict**. Attempts to install or remove preserve both directories and their contents. |
| Delete a favorite with an installed copy and remove it from **In This Project** | The entry disappears from the library. The installation remains removable, and removal affects the selected copy only. |
| Delete the installed copy outside the extension and refresh | The installation disappears from **In This Project** and all available appearances in the library offer **Install** again. |
| Edit the original and then edit the installed copy | Refresh first shows **Library version updated** and then **Modified in project**. |
| Cancel an installation at a controlled point in the copy, simulate a write failure there separately, and retry simultaneously from two windows | Cancellation and failure leave no published partial copy. Successful retries leave a single complete copy and one installation record. |

## Proposed scope and decisions to validate

The first release focuses on desktop VS Code and local projects. The first prototype supports linking an existing folder, classifying it in two categories, finding it by description, installing it, and removing it. The complete first release also supports creating local drafts and importing from public GitHub repositories. GitHub imports require a connection for the initial download. The saved library is usable offline.

Manual ordering and drag and drop, updating a copy from its source, synchronizing the library across computers, and working through SSH, WSL, or containers are deferred. The prototype should help determine whether alphabetical ordering and the **Move to…** menu are enough to organize a large collection.
