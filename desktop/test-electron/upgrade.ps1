# GitHub Actions only: installs and runs the app. Never run this on a work computer.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'Only for GitHub Actions' }
$dir = Join-Path $env:RUNNER_TEMP 'tt'; New-Item -ItemType Directory -Force $dir | Out-Null
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$new = (Get-Item "dist/TimeTracker-Setup-$version.exe").FullName

# 1. The configuration that ends up INSIDE the app
$yml = Get-Content dist/win-unpacked/resources/app-update.yml -Raw
$yml
if ($yml -notmatch 'publisherName') { throw 'app-update.yml has no publisherName: updates would not be checked' }

# 2. The signature check on a PC that does NOT trust our certificate (this one). iFloor's
#    public installer carries the same signature Time Tracker releases will.
gh release download -R codingcodertg/DELIVERY-APP -p RTG-Hub-Setup.exe -D $dir --clobber
$env:SIGNED = Join-Path $dir 'RTG-Hub-Setup.exe'; $env:UNSIGNED = $new
"Windows says: $((Get-AuthenticodeSignature -LiteralPath $env:SIGNED).Status)"
node -e "const {verifyUpdateSignature:v}=require('./update-signature');(async()=>{const s=await v([],process.env.SIGNED),u=await v([],process.env.UNSIGNED);console.log('signed:',s??'ACCEPTED','| unsigned:',u);process.exit(s===null&&u!==null?0:1)})()"
if ($LASTEXITCODE) { throw 'signature check' }
$std = "const {verifySignature:v}=require('electron-updater/out/windowsExecutableCodeSignatureVerifier');v(['RTG Hub (Rodriguez Floor Coverings)'],process.env.SIGNED,{info(){},warn(){}}).then(r=>console.log('electron-updater default check:',r===null?'accepted':'REFUSED'))"
node --no-deprecation -e $std

# 3. 0.0.51 installed and open -> this installer, launched the way the updater does
gh release download v0.0.51 -R codingcodertg/timetracker -p '*.exe' -D $dir --clobber
$p = Start-Process (Join-Path $dir 'TimeTracker-Setup-0.0.51.exe') '/S /currentuser' -PassThru -Wait
"0.0.51 installer: exit code $($p.ExitCode), $([int]($p.ExitTime - $p.StartTime).TotalSeconds) s"
Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*, HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* -ErrorAction SilentlyContinue | Where-Object DisplayName -like 'Time Tracker*' | Format-List DisplayName, UninstallString, InstallLocation
Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs') -ErrorAction SilentlyContinue | ForEach-Object FullName
$exe = Join-Path $env:LOCALAPPDATA 'Programs\Time Tracker\Time Tracker.exe'
if (-not (Test-Path $exe)) { Get-ChildItem $env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)} -Filter 'Time Tracker.exe' -Recurse -Depth 4 -ErrorAction SilentlyContinue | ForEach-Object FullName }
"installed: $((Get-Item $exe).VersionInfo.ProductVersion)"
"0.0.51 app-update.yml:"; Get-Content (Join-Path (Split-Path $exe) 'resources\app-update.yml')
Start-Process $exe; Start-Sleep 10
"open copies of 0.0.51: $(@(Get-Process 'Time Tracker' -ErrorAction SilentlyContinue).Count)"
Start-Process $new '--updated /S --force-run'
# The app closes itself shortly after launching the installer (updater.js, INSTALLER_GRACE_MS)
Start-Sleep -Milliseconds 2500
Get-Process 'Time Tracker' -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | ForEach-Object { "closing the window: $($_.CloseMainWindow())" }
$log = $null
for ($i = 0; $i -lt 60 -and -not $log; $i++) {
  Start-Sleep 3
  $log = Get-ChildItem $env:APPDATA -Filter update.log -Recurse -Depth 1 -ErrorAction SilentlyContinue | Where-Object { (Get-Content $_ -Raw) -match "v$([regex]::Escape($version)) start" }
}
if (-not $log) {
  "installed now: $((Get-Item $exe -ErrorAction SilentlyContinue).VersionInfo.ProductVersion)"
  Get-Process | Where-Object { $_.Path -like '*Time*Tracker*' } | Format-Table Id, StartTime, Path -AutoSize | Out-String -Width 200
  Get-ChildItem $env:APPDATA | ForEach-Object FullName
  Get-ChildItem $env:APPDATA -Recurse -Depth 1 -Include update.log, update-attempts.json, arranque.json -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName; Get-Content $_ }
  Stop-Process -Name 'Time Tracker' -Force -ErrorAction SilentlyContinue; Start-Sleep 2
  '--- opened by hand:'
  $env:ELECTRON_ENABLE_LOGGING = '1'
  $q = Start-Process $exe -PassThru -RedirectStandardOutput (Join-Path $dir 'out.txt') -RedirectStandardError (Join-Path $dir 'err.txt'); Start-Sleep 15
  "exited: $($q.HasExited) $($q.ExitCode)"; Get-Content (Join-Path $dir 'out.txt'), (Join-Path $dir 'err.txt') | Select-Object -First 40
  Get-ChildItem $env:APPDATA -Recurse -Depth 1 -Include update.log -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName; Get-Content $_ }
  throw "$version did not open by itself after the update" }
Start-Sleep 15
"now installed: $((Get-Item $exe).VersionInfo.ProductVersion)"
Get-Content $log.FullName
if ((Get-Item $exe).VersionInfo.ProductVersion -notlike "$version*") { throw 'not updated' }

# 4. A second copy must close by itself (single instance)
$before = @(Get-Process 'Time Tracker').Count
Start-Process $exe; Start-Sleep 8
$after = @(Get-Process 'Time Tracker').Count
"processes before/after opening it twice: $before / $after"
if ((Select-String -Path $log.FullName -Pattern ' start').Count -ne 1) { throw 'a second copy started' }
Stop-Process -Name 'Time Tracker' -Force

# 5. The new updater, on this PC that does not trust the certificate: it must take a
#    file signed by us and refuse one that is not. (iFloor's installer stands in for ours;
#    it is only downloaded, never installed: nobody is signed in here.)
$feedYml = Join-Path (Split-Path $exe) 'resources\app-update.yml'
"provider: generic`nurl: http://127.0.0.1:8123`nupdaterCacheDirName: desktop-updater`npublisherName:`n  - RTG Hub (Rodriguez Floor Coverings)" | Set-Content $feedYml
foreach ($case in @(@('9.0.1', $env:SIGNED, 'v\S+ downloaded 9\.0\.1'), @('9.0.2', $env:UNSIGNED, 'not signed by the application owner'))) {
  $env:FEED_VERSION = $case[0]; $env:FEED_FILE = $case[1]
  $feed = Start-Process node 'test-electron/feed.js' -PassThru; Start-Sleep 3
  Remove-Item $log.FullName; Start-Process $exe
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep 3; if ((Test-Path $log.FullName) -and (Select-String -Path $log.FullName -Pattern $case[2] -Quiet)) { break } }
  "--- offered $($case[0])"; Get-Content $log.FullName | Select-Object -First 14
  $good = Select-String -Path $log.FullName -Pattern $case[2] -Quiet
  if ($case[0] -eq '9.0.2' -and (Select-String -Path $log.FullName -Pattern 'v\S+ downloaded 9\.0\.2' -Quiet)) { $good = $false }
  Stop-Process -Name 'Time Tracker' -Force; Stop-Process $feed -Force; Start-Sleep 2
  if (-not $good) { throw "offered $($case[0]): not what was expected" }
}
