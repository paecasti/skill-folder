# Release a PluginSkills VSIX

## v0.1.0 history

The published [`v0.1.0` tag](https://github.com/paecasti/skill-folder/tree/v0.1.0) points to `2c9a1d70a74c2c1c173638de152de304bdad03e0`. The published VSIX includes the repository URL and package file list introduced in [PR #41](https://github.com/paecasti/skill-folder/pull/41), after that tag's commit. The release asset's SHA-256 is `c8ff12517e9b4279424c4ea35b190e67f248dba7902f16b4dcb0fca3d28556fb`. Keep the historical tag and asset in place. [Published release](https://github.com/paecasti/skill-folder/releases/tag/v0.1.0) · [Source comparison](https://github.com/paecasti/skill-folder/compare/v0.1.0...ab2473d7f4c763554e7234eec4c8986e8326e0de)

## Build the next release

Include the version in `package.json` and `package-lock.json`, the packaging metadata, README, and changelog entry in the release commit. After it is reviewed and merged, put the matching `v<version>` tag on the reviewed `main` commit and push that new tag.

Use a fresh clone with Git, PowerShell 7.4 or later, and Node.js 22 or later. Substitute the release tag if it differs from this example.

```powershell
git clone https://github.com/paecasti/skill-folder.git pluginskills-release
Set-Location pluginskills-release
git switch --detach v0.1.1
./scripts/package-release.ps1
```

The script requires a clean checkout at the tag that matches the manifest and lockfile. It runs the tests, verifies both packaged version fields, and records the tag, source SHA, VSIX filename, and package SHA-256 in `<filename>.release.json`. Keep that record with the tested VSIX.

## Verify the release asset

1. Open the built VSIX as a ZIP archive and inspect `extension/readme.md`. Install the package in a clean VS Code profile and check the download and screenshot walkthrough links from the extension details page. Record the package version, VS Code version, platform, and result in [the validation report](../VALIDACION.md) or the release notes.
2. Upload the tested VSIX and its `.release.json` as release assets. Include the recorded source SHA and package SHA-256 in the release notes.
3. Download both assets from the release page into a separate folder. Compare the download's digest with the copy of the build record retained from testing. Also check that the public tag still points to the recorded source SHA. Run the following commands from the downloaded asset folder with the path to the original record substituted.

```powershell
$record = Get-Content -Raw -LiteralPath '/path/to/tested/pluginskills-0.1.1.vsix.release.json' | ConvertFrom-Json
$publishedRecord = Get-Content -Raw -LiteralPath "$($record.file).release.json" | ConvertFrom-Json
$downloadHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $record.file).Hash.ToLowerInvariant()
if ($downloadHash -cne $record.sha256 -or $publishedRecord.sha256 -cne $record.sha256 -or
    $publishedRecord.tag -cne $record.tag -or $publishedRecord.file -cne $record.file -or
    $publishedRecord.sourceCommit -cne $record.sourceCommit) {
    throw 'The downloaded release does not match the tested VSIX and build record.'
}
git ls-remote https://github.com/paecasti/skill-folder.git "refs/tags/$($record.tag)" "refs/tags/$($record.tag)^{}"
$record.sourceCommit
```

The commit line from `git ls-remote` must match `$record.sourceCommit`. For annotated tags, use the peeled `^{}` line.
