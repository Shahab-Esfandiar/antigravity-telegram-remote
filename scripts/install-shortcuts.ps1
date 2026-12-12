$Root = Split-Path -Parent $PSScriptRoot
$Shell = New-Object -ComObject WScript.Shell
$Desktop = [Environment]::GetFolderPath('Desktop')
$Startup = [Environment]::GetFolderPath('Startup')
$AgyExe = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe'

function New-Shortcut($Path, $Target, $Desc, $Icon) {
    $sc = $Shell.CreateShortcut($Path)
    $sc.TargetPath = $Target
    $sc.WorkingDirectory = $Root
    $sc.Description = $Desc
    if ($Icon -and (Test-Path $Icon)) { $sc.IconLocation = "$Icon,0" }
    $sc.Save()
}

$LaunchVbs = Join-Path $Root 'Launch Antigravity + Bot.vbs'
$StopBat = Join-Path $Root 'Stop Bot.bat'

New-Shortcut (Join-Path $Desktop 'Antigravity Remote.lnk') $LaunchVbs 'Launch Antigravity (port 9333) and Telegram Bot' $AgyExe
New-Shortcut (Join-Path $Desktop 'Stop Antigravity Bot.lnk') $StopBat 'Stop Antigravity Telegram Bot' $null
Write-Host '[+] Desktop shortcuts created: Antigravity Remote, Stop Antigravity Bot' -ForegroundColor Green

$ans = Read-Host 'Add "Antigravity Remote" to Windows Startup (auto-start on login)? [y/N]'
if ($ans -match '^[Yy]$') {
    New-Shortcut (Join-Path $Startup 'Antigravity Remote.lnk') $LaunchVbs 'Launch Antigravity (port 9333) and Telegram Bot' $AgyExe
    Write-Host '[+] Added to Windows Startup' -ForegroundColor Green
} else {
    Write-Host '[+] Skipped Windows Startup' -ForegroundColor Yellow
}
Start-Sleep -Seconds 2
