# PluginSkills for VS Code

Organize skills in a personal library and install the ones you need in the selected project. You can link a local folder, create a draft, or import a skill from a public GitHub repository.

[Changelog](CHANGELOG.md)

## Install from VSIX

Open the [latest release](https://github.com/paecasti/skill-folder/releases/latest), expand **Assets**, and download the versioned `pluginskills-<version>.vsix` file. Use desktop VS Code 1.95 or later.

1. Open **Extensions** in the Activity Bar.
2. In the Extensions view's **More Actions** menu (**…**), choose **Install from VSIX…** and select the file.
3. Open **PluginSkills** in the Activity Bar. Open a local project folder when you want to install a skill in it.

You can also install v0.1.0 from Windows Command Prompt in the download folder. For another release, change the command to use the filename you downloaded.

```cmd
code --install-extension .\pluginskills-0.1.0.vsix
```

Follow the [short walkthrough with screenshots](https://github.com/paecasti/skill-folder/blob/main/docs/favorite-walkthrough.md) to file one favorite in two folders, install it in a project, and remove the project copy.

## Use the library

**My Library** works with or without a project open.

In **My Library**, choose **Edit Private Note** from a favorite's context menu or details. The same note appears wherever that favorite is filed, and **Search My Library** can find it by the note's text. Clear the field and press Enter to remove the note. Notes stay in the local library catalog.

## Back up and restore the library

Use **Export My Library…** in the **My Library** menu or Command Palette to create a local backup folder. Keep the whole folder together. It includes folders, memberships, titles, private notes, drafts, and GitHub imports with their recorded revisions. Linked folders are recorded by path.

In a fresh VS Code profile, use **Restore My Library…** and select the backup folder. Drafts and imports return to the extension's private storage. For linked entries, choose **Relink Folder** and select the original folder or its new location. The backup covers your personal library. Installation records belong to the profile where you installed each skill.

## Install and manage project skills

Open the project where you want to install a skill. In a multi-root workspace, select a project in **In This Project** or when you install a skill.

Use **Select Skill Target** in **In This Project** to choose where **Install** copies a skill. OpenAI Codex uses `.agents/skills/`, Claude Code uses `.claude/skills/`, and GitHub Copilot uses `.github/skills/`. The choice is remembered for the selected project root in the current workspace. **Project Default** uses `pluginSkills.installationPath`, which defaults to `.agents/skills/`.

**My Library** shows the installation status for the selected target. **In This Project** lists managed copies across all targets, so you can remove one copy independently. When you remove an edited copy, the extension asks you to back it up and verifies the backup before proceeding. Installing and moving skill folders has been verified on Windows. On Linux, the extension uses GNU `mv`. Support for publishing skill folders on macOS is pending.

In **In This Project**, right-click an installation and choose **Compare with Library Source** to see which files were added, removed, or modified relative to the library. Select a modified text file to open a read-only diff with the library source on the left and the installed copy on the right.

## Open a skill in VS Code Chat

With the built-in Chat enabled in VS Code 1.109 or later, open an installed skill in **In This Project** or use **Open in Chat**. PluginSkills starts a new conversation in VS Code Chat with `/skill-name` ready to edit or send. The installed skill must be visible to VS Code Chat. [Use Agent Skills in VS Code](https://code.visualstudio.com/docs/agent-customization/agent-skills)

When Chat is unavailable, opening an installed skill in **In This Project** opens the selected copy's `SKILL.md` in the editor.

## Validation

See the [validation report](VALIDACION.md) for completed checks and instructions for running the VS Code and Codex tests.

## Run from source

Open this folder in desktop VS Code with Node.js 22 or later available in the terminal.

```powershell
npm ci
npm test
```

Press **F5** and open **PluginSkills** in the Activity Bar of the development window.

## Package a VSIX

From the repository root with Node.js 22 or later, run the commands below. VSCE builds the extension and writes the versioned VSIX to the repository root.

```sh
npm ci
npx --yes @vscode/vsce@4.1.1 package --githubBranch main
```

For a public release, follow the [tagged VSIX release procedure](docs/releasing.md).

## License

PluginSkills is distributed under the [MIT License](LICENSE). Copyright (c) 2026 paecasti.
