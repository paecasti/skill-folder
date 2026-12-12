# Changelog

## Unreleased

- The README on `main` links to the public VSIX and includes a copyable Windows installation command. The v0.1.0 VSIX was built before this documentation update. [Installation guide update](https://github.com/paecasti/skill-folder/pull/49)

## [v0.1.0](https://github.com/paecasti/skill-folder/releases/tag/v0.1.0) (2026-12-12)

First public VSIX release.

- Link local skill folders, start drafts, or import from public GitHub repositories. Saved GitHub revisions can be installed offline.
- File a favorite in multiple library folders. Search favorites by title, description, or private note.
- Preview and install skills in a selected project root. Choose the default path or a target for OpenAI Codex, Claude Code, or GitHub Copilot.
- Open the installed manifest, compare a project copy with its source, or save an edited copy as a new favorite. You can back up an edited project copy before removing it.
- Export and restore the library, including its folder structure, notes, drafts, and imported revisions. Linked skills may need to be relinked after restore. Installation records stay with the profile that installed the skills.

### Compatibility

- Requires desktop VS Code 1.95 or later and a local project folder for installations. The library also works without a project open.
- **Open in Chat** requires built-in Chat in VS Code 1.109 or later and a skill visible to Chat. When Chat is unavailable, the installed `SKILL.md` opens in the editor.
- Installation and removal were exercised on Windows. Linux uses GNU `mv` to publish skill folders. Support for publishing skill folders on macOS is pending.
