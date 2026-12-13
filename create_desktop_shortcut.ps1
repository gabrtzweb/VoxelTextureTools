$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir 'VoxelTextureTools.lnk'
$vbsLauncher = Join-Path $projectDir 'launch_silent.vbs'
$iconFile = Join-Path $projectDir 'static\app_icon.ico'

if (-not (Test-Path $vbsLauncher)) {
    throw "Launcher not found: $vbsLauncher"
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$shortcut.Arguments = "`"$vbsLauncher`""
$shortcut.WorkingDirectory = $projectDir
$shortcut.Description = 'Launch VoxelTextureTools IDE, background server, and web app (no CMD window)'
if (Test-Path $iconFile) {
    $shortcut.IconLocation = "$iconFile,0"
}
$shortcut.Save()

Write-Output "Desktop shortcut created: $shortcutPath -> $vbsLauncher"
