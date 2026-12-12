#Requires -Version 7.4

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

function Read-VsixEntry($archive, $path) {
    $entry = $archive.GetEntry($path)
    if (!$entry) { throw "Missing $path in the VSIX." }
    $reader = [IO.StreamReader]::new($entry.Open())
    try { $reader.ReadToEnd() } finally { $reader.Dispose() }
}

Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if (git status --porcelain=v1 --untracked-files=all --ignored=matching) {
        throw 'Build the release from a fresh checkout without local changes or generated files.'
    }

    $manifest = Get-Content -Raw -LiteralPath package.json | ConvertFrom-Json
    $lock = Get-Content -Raw -LiteralPath package-lock.json | ConvertFrom-Json -AsHashtable
    $version = $manifest.version
    if ($version -cnotmatch '\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\z') {
        throw "Invalid release version in package.json: $version"
    }
    if ($lock.version -cne $version -or $lock.packages[''].version -cne $version) {
        throw 'The versions in package.json and package-lock.json must match.'
    }

    $tag = "v$version"
    if ((git tag --points-at HEAD --list $tag) -cne $tag) {
        throw "Check out the $tag tag before packaging this version."
    }
    $sourceCommit = git rev-parse HEAD
    $fileName = "pluginskills-$version.vsix"

    npm ci
    npm test
    npx --yes @vscode/vsce@4.1.1 package --githubBranch $tag --out $fileName

    $packagePath = (Resolve-Path -LiteralPath $fileName).Path
    $archive = [IO.Compression.ZipFile]::OpenRead($packagePath)
    try {
        $packagedManifest = Read-VsixEntry $archive 'extension/package.json' | ConvertFrom-Json
        [xml]$vsixManifest = Read-VsixEntry $archive 'extension.vsixmanifest'
        if ($packagedManifest.version -cne $version -or $vsixManifest.PackageManifest.Metadata.Identity.Version -cne $version) {
            throw "The version inside $fileName must match $tag."
        }
    } finally {
        $archive.Dispose()
    }

    $record = [ordered]@{
        tag = $tag
        sourceCommit = $sourceCommit
        file = $fileName
        sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $packagePath).Hash.ToLowerInvariant()
    }
    $record | ConvertTo-Json | Tee-Object -FilePath "$fileName.release.json"
} finally {
    Pop-Location
}
