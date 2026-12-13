param([switch]$BotOnly)

$Root = Split-Path -Parent $PSScriptRoot
$V2Env = Join-Path $Root '.env'
$V2Entry = Join-Path $Root 'src\index.ts'
$SuiteDir = Join-Path $Root 'antigravity-telegram-suite'

function Test-CdpReady {
    try {
        $null = Invoke-RestMethod -Uri 'http://127.0.0.1:9333/json/version' -TimeoutSec 2
        return $true
    } catch {
        return $false
    }
}

if (-not $BotOnly -and -not (Test-CdpReady)) {
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe'
    if ((Test-Path $exe) -and -not (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $exe -ArgumentList '--remote-debugging-port=9333'
        for ($i = 0; $i -lt 15; $i++) {
            if (Test-CdpReady) { break }
            Start-Sleep -Seconds 1
        }
    }
}

if ((Test-Path $V2Env) -and (Test-Path $V2Entry)) {
    $runningV2 = Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'src[/\\]index\.ts' }
    if (-not $runningV2) {
        $nodeArgs = @('--import', 'tsx', 'src/index.ts')
        if (-not $BotOnly) {
            $nodeArgs += '--exit-with-host'
        }
        Start-Process -FilePath 'node' -ArgumentList $nodeArgs -WorkingDirectory $Root -WindowStyle Hidden
    }
} else {
    $running = Get-CimInstance Win32_Process -Filter "name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*antigravity-telegram-suite*' -and ($_.CommandLine -like '*watchdog.js*' -or $_.CommandLine -like '*index.js*') }
    if (-not $running -and (Test-Path (Join-Path $SuiteDir 'src\watchdog.js'))) {
        Start-Process -FilePath 'node' -ArgumentList 'src/watchdog.js' -WorkingDirectory $SuiteDir -WindowStyle Hidden
    }
}
