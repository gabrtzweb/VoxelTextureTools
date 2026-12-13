$ErrorActionPreference = 'SilentlyContinue'

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pythonExe = Join-Path $projectDir '.venv\Scripts\python.exe'
$appPy = Join-Path $projectDir 'app.py'

# Launch or focus the IDE on the project folder
$candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity IDE\Antigravity IDE.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe')
)
$ideExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $ideExe) {
    $cmd = Get-Command code -ErrorAction SilentlyContinue
    if ($cmd) { $ideExe = $cmd.Source }
}
if ($ideExe) {
    Start-Process -FilePath $ideExe -ArgumentList "`"$projectDir`"" -WorkingDirectory $projectDir
}

function Test-PortOpen {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', 5000, $null, $null)
        $connected = $iar.AsyncWaitHandle.WaitOne(150, $false)
        if ($connected) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

# Start the Flask server hidden if port 5000 is not already listening
if (-not (Test-PortOpen)) {
    if (Test-Path $pythonExe) {
        Start-Process -FilePath $pythonExe -ArgumentList "`"$appPy`"" -WorkingDirectory $projectDir -WindowStyle Hidden
        for ($i = 0; $i -lt 30; $i++) {
            if (Test-PortOpen) { break }
            Start-Sleep -Milliseconds 150
        }
    }
}

Start-Process 'http://127.0.0.1:5000'
