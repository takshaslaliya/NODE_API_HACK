$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$src = $PSScriptRoot
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$zipDest = Join-Path $PSScriptRoot "SplitEase-server-$stamp.zip"
$staging = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null

# Only deploy runtime files. Never stage user data, secrets or session files.
$files = @('package.json','package-lock.json','server.js','logo.png','schema.sql','ecosystem.config.cjs','DEPLOY.md','test/regression.test.js','src/scripts/init_mysql.js','src/scripts/init_mysql.sql')
foreach ($folder in @('src/models','src/services','src/middleware','src/routes','src/controllers','src/utils','src/config','public')) {
    $files += Get-ChildItem -LiteralPath (Join-Path $src $folder) -File |
        Where-Object { $_.Extension -in '.js','.html','.css','.png','.svg' } |
        ForEach-Object { "$folder/$($_.Name)" }
}
foreach ($name in $files) {
    $dest = Join-Path $staging $name
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    Copy-Item -LiteralPath (Join-Path $src $name) -Destination $dest
}
$zip = [System.IO.Compression.ZipFile]::Open($zipDest, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($name in $files) {
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $staging $name), $name) | Out-Null
    }
} finally {
    $zip.Dispose()
}
$tarDest = Join-Path $PSScriptRoot "SplitEase-server-$stamp.tar.gz"
tar -czf $tarDest -C $staging .
if ($LASTEXITCODE -ne 0) { throw 'Could not create tarball' }
if ((Resolve-Path -LiteralPath $staging).Path -eq $staging -and (Split-Path $staging -Leaf) -match '^[a-f0-9]{32}$') {
    Remove-Item -LiteralPath $staging -Recurse -Force
}
Get-Item -LiteralPath $zipDest,$tarDest | Select-Object Name, Length
