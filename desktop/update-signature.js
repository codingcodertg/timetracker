'use strict';
// Who may sign an update of this app. Same check as iFloor's desktop/certificado.js
// (deliveries-app), without the part that touches the Windows certificate store:
// this app never installs a certificate.
//
// electron-updater's own check asks Windows for a "Valid" signature. Our certificate
// is self-signed, so on a PC that does not trust it the answer is "UnknownError" and
// EVERY later update would be refused. Here WinVerifyTrust checks that the signature
// is intact and matches the file, and the signer has to be exactly our certificate:
//   0x00000000  valid (this PC trusts the certificate)
//   0x800B0109  CERT_E_UNTRUSTEDROOT: signature and file are right, root not trusted
// Anything else (unsigned, altered, another signer) is refused.
//
// It only runs if the INSTALLED app has publisherName in resources/app-update.yml
// (package.json -> build.win.publisherName). 0.0.51 and older do not, and check nothing.
const { execFile } = require('node:child_process');

const THUMBPRINT = 'C2BF7ED83904BA267B9706BBECC9193FCD7D65DD'; // public; valid until 2031-12-06
const ACCEPTED = new Set(['0X00000000', '0X800B0109']);

/** null = accepted; otherwise the reason (what electron-updater expects). */
function decideSignature(code, thumbprint) {
  if (!ACCEPTED.has(String(code || '').toUpperCase())) return 'signature not accepted (WinVerifyTrust ' + (code || '?') + ')';
  if ((thumbprint || '').toUpperCase() !== THUMBPRINT) return 'signed with another certificate: ' + (thumbprint || 'none');
  return null;
}

const WVT_SCRIPT = "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n$src = @'\nusing System; using System.Runtime.InteropServices;\npublic static class TtWvt {\n  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]\n  struct FileInfo { public uint cbStruct; public string pcwszFilePath; public IntPtr hFile; public IntPtr pgKnownSubject; }\n  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]\n  struct Data { public uint cbStruct; public IntPtr pPolicyCallbackData; public IntPtr pSIPClientData; public uint dwUIChoice;\n    public uint fdwRevocationChecks; public uint dwUnionChoice; public IntPtr pFile; public uint dwStateAction; public IntPtr hWVTStateData;\n    public IntPtr pwszURLReference; public uint dwProvFlags; public uint dwUIContext; public IntPtr pSignatureSettings; }\n  [DllImport(\"wintrust.dll\", CharSet = CharSet.Unicode)]\n  static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, ref Data data);\n  public static int Check(string path) {\n    var action = new Guid(\"00AAC56B-CD44-11d0-8CC2-00C04FC295EE\");\n    var fi = new FileInfo { cbStruct = (uint)Marshal.SizeOf(typeof(FileInfo)), pcwszFilePath = path };\n    IntPtr pfi = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(FileInfo)));\n    try {\n      Marshal.StructureToPtr(fi, pfi, false);\n      var d = new Data { cbStruct = (uint)Marshal.SizeOf(typeof(Data)), dwUIChoice = 2, fdwRevocationChecks = 0, dwUnionChoice = 1, pFile = pfi, dwStateAction = 1, dwProvFlags = 0x10 };\n      int r = WinVerifyTrust(new IntPtr(-1), ref action, ref d);\n      d.dwStateAction = 2; WinVerifyTrust(new IntPtr(-1), ref action, ref d);\n      return r;\n    } finally { Marshal.FreeHGlobal(pfi); }\n  }\n}\n'@\nAdd-Type -TypeDefinition $src\n$r = [TtWvt]::Check($env:TT_UPDATE_FILE)\n$s = Get-AuthenticodeSignature -LiteralPath $env:TT_UPDATE_FILE\n('0x{0:X8}' -f $r) + '|' + [string]$s.SignerCertificate.Thumbprint";

function verifyUpdateSignature(_publisherNames, file) {
  return new Promise((resolve) => {
    const env = { ...process.env, TT_UPDATE_FILE: file };
    // A PSModulePath inherited from PowerShell 7 stops Windows PowerShell from loading its modules.
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WVT_SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 90000, env },
      (err, stdout) => {
        if (err) return resolve('could not check the signature: ' + err.message);
        const [code, thumbprint] = (String(stdout).trim().split(/\r?\n/).pop() || '').split('|');
        resolve(decideSignature(code, thumbprint));
      });
  });
}

module.exports = { verifyUpdateSignature, decideSignature, THUMBPRINT };
