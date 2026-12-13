$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir 'VoxelTextureTools.lnk'
$iconFile = Join-Path $projectDir 'static\app_icon.ico'

$candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity IDE\Antigravity IDE.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe')
)

$ideExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $ideExe) {
    $cmd = Get-Command code -ErrorAction SilentlyContinue
    if ($cmd) {
        $ideExe = $cmd.Source
    }
}

if (-not $ideExe) {
    throw 'Could not locate Antigravity IDE or VS Code executable.'
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $ideExe
$shortcut.Arguments = "`"$projectDir`""
$shortcut.WorkingDirectory = $projectDir
$shortcut.Description = 'Open VoxelTextureTools in IDE (server auto-starts in IDE terminal)'
if (Test-Path $iconFile) {
    $shortcut.IconLocation = "$iconFile,0"
}
$shortcut.Save()

Write-Output "Desktop shortcut created: $shortcutPath -> $ideExe"
