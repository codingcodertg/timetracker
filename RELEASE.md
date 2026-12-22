# Releasing the desktop app (Windows)

Releases are **signed**, by hand, with the same key as iFloor. GitHub Actions only
makes unsigned test builds. The app stays out of the Microsoft Store (owner, 2026-12-21).

- Installed apps read `latest.yml` from the latest GitHub release of `codingcodertg/timetracker`.
- The hub's download button and the app's "Download" button use
  `/api/download/timetracker`, which serves the copy in Vercel Blob
  (`apps/TimeTracker-Setup.exe`) first and GitHub only if that copy is missing.
  **Both places have to be updated.**

## What must never change

| Setting | Why |
| --- | --- |
| `build.win.publisherName` = `["RTG Hub (Rodriguez Floor Coverings)"]` | Written into `resources/app-update.yml`. It turns the signature check on. |
| `desktop/update-signature.js` | Decides that check: signature intact and signer = our thumbprint `C2BF7ED8…65DD`. |
| Signing with a timestamp (electron-builder's default) | Without it the signature stops being valid when the certificate expires (2031-12-06). |
| `appId`, `nsis` options | A different value installs a second app next to the old one. |

Never publish an unsigned build. 0.0.51 and older would install it; 0.0.52 and later refuse it.

Without `update-signature.js`, electron-updater requires Windows to call the signature
"Valid". With our self-signed certificate that only happens on PCs that trust it, so all
the others would be **unable to update ever again**. The owner's PC trusts it: an update
that works there proves nothing about the rest. We do not install the certificate on
anybody's PC.

A new certificate needs two releases: first one signed with the OLD key whose
`update-signature.js` accepts both thumbprints, and only then one signed with the new key.

## 1. Before

1. Version bumped in `desktop/package.json`, PR merged to `main`, checks green.
2. Clean copy of `main`, PowerShell:
   ```powershell
   cd desktop
   Remove-Item -Recurse -Force dist -ErrorAction SilentlyContinue
   npm ci
   npm test
   ```
3. The active-window module must be there, or the build silently loses the app label:
   `Test-Path node_modules/get-windows/lib/binding/napi-9-win32-unknown-x64/node-get-windows.node`
   (if `False`: `npm rebuild get-windows`).

## 2. Build and sign

electron-builder signs the app, the uninstaller and the installer, and only then
computes `latest.yml` and the blockmap, so they always match.

```powershell
$env:CSC_LINK = "<path to the .pfx>"
$env:CSC_KEY_PASSWORD = "<its password>"
npx electron-builder --win nsis --publish never
Remove-Item Env:CSC_LINK, Env:CSC_KEY_PASSWORD
```

If it fails with "Cannot create symbolic link", extract `winCodeSign-2.6.0.7z` by hand into
`%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0` with
`node_modules\7zip-bin\win\x64\7za.exe x -y "-xr!darwin"`.

### If the installer is signed AFTER building instead

Avoid it: the app inside stays unsigned. If there is no other way, the file changed, so
`latest.yml` has to be regenerated and the old blockmap deleted (without it the apps
download the whole file):

```powershell
$env:V = (Get-Content package.json -Raw | ConvertFrom-Json).version
Remove-Item "dist/TimeTracker-Setup-$env:V.exe.blockmap"
node -e "const fs=require('fs'),c=require('crypto'),n='TimeTracker-Setup-'+process.env.V+'.exe',b=fs.readFileSync('dist/'+n),h=c.createHash('sha512').update(b).digest('base64');fs.writeFileSync('dist/latest.yml',['version: '+process.env.V,'files:','  - url: '+n,'    sha512: '+h,'    size: '+b.length,'path: '+n,'sha512: '+h,'releaseDate: \''+new Date().toISOString()+'\'',''].join('\n'))"
```

## 3. Check before publishing (all four)

```powershell
$env:V = (Get-Content package.json -Raw | ConvertFrom-Json).version
# a) signer and timestamp, installer and app. Status "Valid" or "UnknownError" are both fine;
#    "NotSigned" or "HashMismatch" are not.
"dist/TimeTracker-Setup-$env:V.exe", "dist/win-unpacked/Time Tracker.exe" | ForEach-Object {
  $s = Get-AuthenticodeSignature $_; "$($s.Status) $($s.SignerCertificate.Thumbprint) timestamp: $($s.TimeStamperCertificate.Subject)" }
# b) the check the installed apps will run: must say ACCEPTED
node -e "require('./update-signature').verifyUpdateSignature([],require('path').resolve('dist/TimeTracker-Setup-'+process.env.V+'.exe')).then(r=>console.log(r??'ACCEPTED'))"
# c) must contain publisherName
Get-Content dist/win-unpacked/resources/app-update.yml
# d) latest.yml describes THIS file: must say true
node -e "const fs=require('fs'),b=fs.readFileSync('dist/TimeTracker-Setup-'+process.env.V+'.exe'),y=fs.readFileSync('dist/latest.yml','utf8');console.log(y.split(require('crypto').createHash('sha512').update(b).digest('base64')).length===3&&y.includes('size: '+b.length)&&y.includes('version: '+process.env.V+'\n'))"
```

## 4. Publish

Outside working hours. As a draft first, so that no app sees a half-uploaded release:

```powershell
git tag "v$env:V"; git push origin "v$env:V"
gh release create "v$env:V" -R codingcodertg/timetracker --draft --verify-tag --title "$env:V" --notes "Time Tracker $env:V" (Get-Item "dist/TimeTracker-Setup-$env:V.exe*").FullName dist/latest.yml
gh release view "v$env:V" -R codingcodertg/timetracker     # installer, blockmap and latest.yml
```

Then the hub's copy, from `deliveries-app` (it has the Blob token):

```powershell
$env:EXE = "<full path to TimeTracker-Setup-X.Y.Z.exe>"
node --env-file=.env.local -e "require('@vercel/blob').put('apps/TimeTracker-Setup.exe',require('fs').readFileSync(process.env.EXE),{access:'private',addRandomSuffix:false,allowOverwrite:true,contentType:'application/octet-stream'}).then(r=>console.log(r.pathname))"
```

And the switch that makes it live:

```powershell
gh release edit "v$env:V" -R codingcodertg/timetracker --draft=false --latest
```

## 5. Prove it

- On a PC that does **not** trust our certificate
  (`certutil -user -verifystore Root C2BF7ED83904BA267B9706BBECC9193FCD7D65DD` fails there),
  with the previous version installed: open it, let it update, check the version in the title.
- `%APPDATA%\Time Tracker\update.log` (0.0.52 and later) says what happened: check,
  download, signature, install.
- **0.0.52 is the first version that checks signatures.** Before trusting it, publish a
  small 0.0.53 soon after and confirm 0.0.52 -> 0.0.53 on such a PC.

## What people see

**From 0.0.51 or older.** Nothing new is needed on their side. Those versions look for updates
only when the app is opened, do not check signatures, and download in the background. The page
shows "ready" with an install button, which opens the installer wizard; or, if they just
close the app, it installs silently and they open it again themselves. That old button does
**not** protect a running clock (the installer closes the app), so tell people to stop
the clock first.

**From 0.0.52.** Checks on opening, every 4 h or so, and after waking up. With the clock
running, on break, or with anything unsent: a small notice. Once everything has been stopped
and sent for a minute: the required-update screen. Offline: nothing. If the installer cannot
run (Windows Smart App Control, for example): work goes on, with a "Download" button.
The rules are in `desktop/update-policy.js`.

## Rollback

- **Stop it from spreading:** `gh release edit vX.Y.Z -R codingcodertg/timetracker --draft`.
  The previous release becomes the latest one, and apps that had downloaded the bad one but
  not installed it stop asking for it at their next check (0.0.52 and later).
  Put the previous installer back in Blob too (step 4).
- **PCs that already installed it:** updates never go backwards. Publish the old code with a
  HIGHER version, **signed**, and keeping `publisherName` and `update-signature.js`:
  0.0.51's code as it was would refuse every later update.
- **One PC, right now:** stop the clock, uninstall, install the earlier release by hand.

Everything the clock saves is on the server, not in the installed files.
