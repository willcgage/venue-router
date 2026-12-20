<#
.SYNOPSIS
  The Venue Router icon by the clock. The installer starts it whenever someone signs in to Windows.

.DESCRIPTION
  Venue Router itself runs in the background, with no desktop, whether or not anyone is signed in. This small
  companion runs on the desktop of whoever is signed in and shows that it is there:

    - the icon is blue while Venue Router is answering, and grey with an amber mark when it is not;
    - a double-click, or "Open Venue Router", opens it in the browser;
    - "Check for updates" asks Venue Router to ask GitHub whether there is a newer version, and when there is one
      offers to install it there and then: Download and install, Not now, or Skip this version;
    - "Install version ...", or a click on the message that says a version is available, does the same: it downloads the installer, checks it against the SHA-256 that GitHub
      publishes for that file, and starts it. Windows then asks for permission in the usual way.

  It never stops, starts or changes Venue Router, and closing it leaves Venue Router running. It talks only to
  Venue Router on this computer, and to github.com when you choose to install an update.

  -SelfTest builds everything, reads the state once, prints it and exits without showing an icon. It is how the
  script is checked.
#>
param(
  [string]$AppDir = '',
  [switch]$SelfTest,
  [string]$VerifyFile = '',
  [string]$VerifySha = ''
)
$ErrorActionPreference = 'Stop'

# Where Windows is set to allow only trusted scripts their full language, this script cannot draw an icon. Leave quietly.
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 0 }

if (-not $AppDir) { $AppDir = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent }
$AppDir = $AppDir.TrimEnd('\')
$releases = 'https://github.com/willcgage/venue-router/releases/download/'

# The address Venue Router answers on, from the shortcut the installer writes beside the app
function Get-BaseUrl {
  try {
    $line = Get-Content (Join-Path $AppDir 'Venue Router.url') -ErrorAction Stop | Where-Object { $_ -match '^URL=(http://localhost:\d+/)\s*$' } | Select-Object -First 1
    if ($line -match '^URL=(http://localhost:\d+/)') { return $Matches[1] }
  } catch {}
  return 'http://localhost:8787/'
}

# What Venue Router says about itself, or $null when it is not answering
function Get-State([string]$Base, [switch]$CheckNow) {
  try {
    if ($CheckNow) { return Invoke-RestMethod -Uri ($Base + 'update/check') -Method Post -Body '{}' -ContentType 'application/json' -TimeoutSec 20 -UseBasicParsing }
    return Invoke-RestMethod -Uri ($Base + 'update') -TimeoutSec 4 -UseBasicParsing
  } catch {}
  # Before its first-time setup the app answers with its setup page and nothing else
  try {
    $page = Invoke-WebRequest -Uri $Base -TimeoutSec 4 -UseBasicParsing
    if ($page.StatusCode -eq 200) { return [pscustomobject]@{ version = ''; setup = $true; off = $true; newer = $false; latest = ''; asset = $null; error = '' } }
  } catch {}
  return $null
}

function Test-FileSha([string]$Path, [string]$Sha) {
  if ($Sha -notmatch '^[0-9a-fA-F]{64}$') { return $false }
  return ((Get-FileHash -Path $Path -Algorithm SHA256).Hash -ieq $Sha)
}

# One line for the icon's tip and the top of its menu
function Get-StatusText($State) {
  if (-not $State) { return 'Venue Router is not answering' }
  if ($State.setup) { return 'Venue Router is running and waiting to be set up' }
  $text = 'Venue Router ' + $State.version + ' is running'
  if ($State.newer -and -not $State.off) { $text += '. Version ' + $State.latest + ' is available' }
  return $text
}

# A version someone chose to skip is kept for that person, so the icon stays quiet about it until a later one comes out
$skipFile = Join-Path $env:LOCALAPPDATA 'Venue Routerskipped-version.txt'
function Get-Skipped { try { return ([string](Get-Content $skipFile -ErrorAction Stop | Select-Object -First 1)).Trim() } catch { return '' } }
function Set-Skipped([string]$Version) {
  try {
    if ($Version) { [void](New-Item -ItemType Directory -Force -Path (Split-Path $skipFile -Parent)); Set-Content -Path $skipFile -Value $Version -Encoding ASCII }
    elseif (Test-Path $skipFile) { Remove-Item $skipFile -Force }
  } catch {}
}

if ($VerifyFile) { if (Test-FileSha $VerifyFile $VerifySha) { 'match'; exit 0 } else { 'no match'; exit 1 } }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# The icon is drawn here, so nothing but this script has to be installed for it
function New-TrayIcon([bool]$Up, [bool]$Newer) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $back = if ($Up) { [System.Drawing.Color]::FromArgb(47, 109, 246) } else { [System.Drawing.Color]::FromArgb(120, 124, 132) }
  $brush = New-Object System.Drawing.SolidBrush $back
  $g.FillEllipse($brush, 1, 1, 30, 30)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 3.2
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  # Two crossing paths, as on the app's own mark
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 8, 11), (New-Object System.Drawing.PointF 14, 11), (New-Object System.Drawing.PointF 18, 21), (New-Object System.Drawing.PointF 24, 21)))
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 8, 21), (New-Object System.Drawing.PointF 14, 21), (New-Object System.Drawing.PointF 18, 11), (New-Object System.Drawing.PointF 24, 11)))
  if (-not $Up -or $Newer) {
    $dot = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(245, 158, 11))
    $g.FillEllipse($dot, 20, 0, 12, 12)
    $dot.Dispose()
  }
  $pen.Dispose(); $brush.Dispose(); $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

# The one question asked before an update: its buttons say what they do. Returns install, skip or later; closing the
# window is later. -Build makes the window without showing it, for the self-test.
function New-UpdateDialog([string]$Latest, [string]$Running) {
  $f = New-Object System.Windows.Forms.Form
  $f.Text = 'Venue Router'; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false
  $f.StartPosition = 'CenterScreen'; $f.TopMost = $true; $f.ShowInTaskbar = $true; $f.AutoScaleMode = 'Dpi'
  $f.Font = [System.Drawing.SystemFonts]::MessageBoxFont; $f.ClientSize = New-Object System.Drawing.Size 470, 190; $f.Tag = 'later'
  $title = New-Object System.Windows.Forms.Label
  $title.Text = "Version $Latest is available"; $title.Font = New-Object System.Drawing.Font($f.Font.FontFamily, ($f.Font.Size + 3), [System.Drawing.FontStyle]::Bold)
  $title.SetBounds(16, 14, 438, 28)
  $body = New-Object System.Windows.Forms.Label
  $body.Text = "This computer is running $Running.`n`nVenue Router stops for about a minute while it updates, so do not do this during a service. Your setup is kept. Windows will ask for permission to install."
  $body.SetBounds(16, 46, 438, 84)
  $mk = { param($text, $x, $w, $tag) $b = New-Object System.Windows.Forms.Button; $b.Text = $text; $b.SetBounds($x, 142, $w, 32); $b.Tag = $tag; $b.add_Click({ $this.FindForm().Tag = $this.Tag; $this.FindForm().Close() }); $b }
  $go = & $mk 'Download and install' 16 170 'install'
  $later = & $mk 'Not now' 196 110 'later'
  $skip = & $mk 'Skip this version' 316 138 'skip'
  $f.Controls.AddRange(@($title, $body, $go, $later, $skip))
  $f.AcceptButton = $go; $f.CancelButton = $later
  return $f
}
function Show-UpdateChoice([string]$Latest, [string]$Running) {
  $f = New-UpdateDialog $Latest $Running
  [void]$f.ShowDialog(); $choice = [string]$f.Tag; $f.Dispose()
  return $choice
}

$base = Get-BaseUrl

if ($SelfTest) {
  $state = Get-State $base
  $icons = @((New-TrayIcon $true $false), (New-TrayIcon $true $true), (New-TrayIcon $false $false))
  [pscustomobject]@{ base = $base; answering = [bool]$state; status = (Get-StatusText $state); version = $(if ($state) { $state.version } else { '' }); icons = $icons.Count; iconSize = $icons[0].Width; dialogButtons = @((New-UpdateDialog '9.9.9' '1.0.0').Controls | Where-Object { $_ -is [System.Windows.Forms.Button] } | ForEach-Object { $_.Text }) } | ConvertTo-Json -Compress
  exit 0
}

# One icon for each person signed in, however many times this is started
$made = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\VenueRouterTray', [ref]$made)
if (-not $made) { exit 0 }

$script:state = $null
$script:told = ''
$script:offer = $false
$tray = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$head = $menu.Items.Add('Venue Router'); $head.Enabled = $false
[void]$menu.Items.Add('-')
$open = $menu.Items.Add('Open Venue Router'); $open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$check = $menu.Items.Add('Check for updates')
# Whether this icon can install the version on offer. Kept in its own variable: a menu item's Visible reads as false
# whenever the menu is closed, so it cannot be asked.
$script:canInstall = $false
$install = $menu.Items.Add('Install the new version'); $install.Available = $false
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Hide this icon')
$tray.ContextMenuStrip = $menu

function Update-Tray {
  $s = $script:state
  $newer = [bool]($s -and $s.newer -and -not $s.off)
  $skipped = [bool]($newer -and (Get-Skipped) -eq [string]$s.latest)
  $old = $tray.Icon
  $tray.Icon = New-TrayIcon ([bool]$s) ($newer -and -not $skipped)
  if ($old) { $old.Dispose() }
  $text = Get-StatusText $s
  $head.Text = $text
  $tray.Text = if ($text.Length -gt 63) { $text.Substring(0, 63) } else { $text }
  $check.Enabled = [bool]$s
  $script:canInstall = [bool]($newer -and $s.asset -and $s.asset.url -and $s.asset.sha256)
  $install.Available = $script:canInstall
  if ($script:canInstall) { $install.Text = 'Install version ' + $s.latest + $(if ($skipped) { ' (skipped)...' } else { '...' }) }
  # Say once, when a newer version is first seen
  if ($newer -and -not $skipped -and $script:told -ne $s.latest) {
    $script:told = $s.latest
    $script:offer = $true
    $tray.ShowBalloonTip(8000, 'Venue Router', 'Version ' + $s.latest + ' is available. ' + $(if ($script:canInstall) { 'Click here to install it.' } else { 'Open Venue Router to see where to get it.' }), [System.Windows.Forms.ToolTipIcon]::Info)
  }
}

function Show-Note([string]$Text, [string]$Kind = 'Information') {
  [void][System.Windows.Forms.MessageBox]::Show($Text, 'Venue Router', 'OK', $Kind)
}

function Install-Update {
  $s = $script:state
  if (-not ($s -and $s.newer -and $s.asset)) { return }
  $a = $s.asset
  # Only ever this project's own release files, over a secure connection
  if (-not ([string]$a.url).StartsWith($releases) -or [string]$a.name -notmatch '^VenueRouter-[\d.]+-windows-x64-setup\.exe$') { Show-Note 'The update is not where it should be, so it was not downloaded.' 'Warning'; return }
  $choice = Show-UpdateChoice ([string]$s.latest) ([string]$s.version)
  if ($choice -eq 'skip') { Set-Skipped ([string]$s.latest); $script:offer = $false; Update-Tray; return }
  if ($choice -ne 'install') { return }
  $file = Join-Path $env:TEMP ([string]$a.name)
  try {
    $script:offer = $false
    $tray.ShowBalloonTip(5000, 'Venue Router', 'Downloading version ' + $s.latest + '...', [System.Windows.Forms.ToolTipIcon]::Info)
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    if (Test-Path $file) { Remove-Item $file -Force }
    $client = New-Object System.Net.WebClient
    $client.Headers.Add('User-Agent', 'venue-router')
    $client.DownloadFile([string]$a.url, $file)
    $client.Dispose()
  } catch { Show-Note "The download did not finish.`n`n$($_.Exception.Message)" 'Warning'; return }
  if (-not (Test-FileSha $file ([string]$a.sha256))) {
    Remove-Item $file -Force -ErrorAction SilentlyContinue
    Show-Note 'The downloaded file is not the one that was published: its SHA-256 does not match. It has been deleted and nothing was installed.' 'Error'
    return
  }
  try { Start-Process -FilePath $file -ArgumentList '/SILENT', '/SUPPRESSMSGBOXES' }
  catch { Show-Note 'The installer was not started, so nothing has changed.' 'Warning'; return }
  # The installer starts a fresh icon when it has finished
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
}

$open.add_Click({ Start-Process $base })
$tray.add_DoubleClick({ Start-Process $base })
$check.add_Click({
  $s = Get-State $base -CheckNow
  if ($s) { $script:state = $s }
  Update-Tray
  if (-not $s) { Show-Note 'Venue Router is not answering, so it could not check.' 'Warning' }
  elseif ($s.off) { Show-Note 'Checking for updates is switched off. An engineer can switch it on in Venue Router, under Spaces.' }
  elseif ($s.newer -and $script:canInstall) { Install-Update }
  elseif ($s.newer) { Show-Note ('Version ' + $s.latest + ' is available. This computer is running ' + $s.version + '. It cannot be installed from here: open Venue Router to see where to get it.') }
  elseif ($s.error -and -not $s.latest) { Show-Note ('The check did not work: ' + $s.error) 'Warning' }
  else { Show-Note ('This is the latest version, ' + $s.version + '.') }
})
$install.add_Click({ Install-Update })
# The message that says a version is available is itself the way to install it
# Only that message: a click on the one that says a download has started does nothing
$tray.add_BalloonTipClicked({ if ($script:offer -and $script:canInstall) { $script:offer = $false; Install-Update } })
$quit.add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 15000
$timer.add_Tick({ $script:state = Get-State $base; Update-Tray })
$script:state = Get-State $base
Update-Tray
$tray.Visible = $true
$timer.Start()
[System.Windows.Forms.Application]::Run()
$timer.Dispose(); $tray.Dispose(); $mutex.ReleaseMutex()
