# PluginSkills for VS Code

Organize skills in a personal library and install the ones you need in the selected project. You can link a local folder, create a draft, or import a skill from a public GitHub repository.

## Run from source

Open this folder in desktop VS Code with Node.js 22 or later available in the terminal.

```powershell
npm ci
npm test
```

Press **F5** and open **PluginSkills** in the Activity Bar of the development window. **My Library** works with or without a project open. Open the project where you want to install a skill in that window. In a multi-root workspace, select a project in **In This Project** or when you install a skill.

The default destination is `.agents/skills/`. Set `pluginSkills.installationPath` to change the relative path for a project. When you remove an edited copy, the extension asks you to back it up and verifies the backup before proceeding. Installing and moving skill folders has been verified on Windows. On Linux, the extension uses GNU `mv`. Support for publishing skill folders on macOS is pending.

## Open a skill in Codex

With the Codex desktop app installed, open a skill in **In This Project** or use its **Open in Chat** action. PluginSkills opens a new local chat for that project with `$skill-name` in the composer. Press Enter when you are ready to send it. The skill must be in a discovery path that Codex reads. [Codex chat links](https://learn.chatgpt.com/docs/reference/commands#chats)

## Git history

The development environment denied write access to the index in `.git`. The documentation and implementation commits are stored in `.pluginskills-history`.

```powershell
git --git-dir=.pluginskills-history --work-tree=. log --oneline
git --git-dir=.pluginskills-history --work-tree=. status --short
```

See the [validation report](VALIDACION.md) for completed checks and instructions for running the VS Code and Codex tests.
