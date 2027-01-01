# Building Similia for Windows

**Not tried yet.** Everything here was prepared on a Mac: no Windows computer has built or run it. The first build may need fixes.

## Once: what the computer needs

Windows 10 or 11, 64-bit, with about 15 GB free and internet for the build. Open PowerShell:

```powershell
winget install Git.Git OpenJS.NodeJS.LTS Rustlang.Rustup StrawberryPerl.StrawberryPerl
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Close PowerShell and open it again, then check:

```powershell
node --version      # 24 or later
perl --version      # Strawberry Perl; it builds the encryption (OpenSSL inside SQLCipher)
rustup toolchain install 1.95.0
```

If `node` is older than 24, install 24 from nodejs.org: the tests and the book builder need it.

## Build

Put the project in a short folder such as `C:\similia`: OpenSSL makes long paths and Windows still limits them.

```powershell
cd C:\similia
$env:RUSTUP_TOOLCHAIN = "1.95.0"
npm ci
npm run build:books
New-Item -ItemType Directory -Force apps\desktop\src-tauri\resources
Copy-Item packages\books-pipeline\dist\books.db apps\desktop\src-tauri\resources\books.db
cd apps\desktop\src-tauri
cargo test
cd ..
npm run tauri -- build
```

`npm run build:books` fetches the book texts and rewrites `sources.manifest.json` and `apps/web/src/data/books-excerpt.json`; do not commit those two from here. Or copy a `books.db` that is already built.

The installer is `apps\desktop\src-tauri\target\release\bundle\nsis\Similia_0.1.0_x64-setup.exe`. It is large, about 130 MB more than the app, because it carries Microsoft WebView2 for a computer without internet.

## Install

1. Copy the setup file over and open it.
2. Windows says "Windows protected your PC", because the installer is not signed. Choose **More info**, then **Run anyway**.
3. Allow it to make changes. It needs that to let phones through the firewall, on Private networks only.
4. In Windows, open Settings, Network & internet, the Wi-Fi, and choose **Private network**.

Records are in `%APPDATA%\com.similia.desktop`, and their key is in Windows Credential Manager. **Copying that folder to another computer does not work without the key: use Backup in the app.** When uninstalling, leave "Delete the application data" unticked, or the records are gone.

## Check on the first Windows build

| Check | Expected |
|---|---|
| Install with the internet off | Similia opens |
| Set up a clinic, restart Windows, open Similia | The PIN works and the records are there: the key survived |
| Credential Manager, Windows Credentials | An entry for `com.similia.desktop` |
| A Windows user name with a space or Hindi letters | Similia opens and makes a backup |
| Pair a phone on a Private network | Works, and Windows asks nothing |
| Change the network to Public, then Pair a phone | A red note says the network is Public |
| `netsh advfirewall firewall show rule name="Similia sync"` | One rule: Domain, Private; TCP 47821. Gone after uninstalling |
| Restore a backup | Works while the app is open. Windows cannot move open files, so this is the likeliest to fail |
| Play a recording from a phone, and jump around in it | Sound starts at once |
| Print a prescription | Only the prescription, on A5 |
| Screen at 125% and 150% | Nothing is cut off |

## Building without a Windows computer

[build-windows.yml](../../../.github/workflows/build-windows.yml) builds the installer on GitHub's Windows machines, then installs and uses it on a second one ([check.ts](check.ts)). It starts by hand only: **Actions, Windows installer, Run workflow**. The installer and the pictures are kept with the run for 3 days.
