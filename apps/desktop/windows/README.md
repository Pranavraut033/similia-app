# Building Similia for Windows

Built and checked on a GitHub Windows machine, see [below](#what-has-been-checked). The steps for building on your own computer are the same ones, but nobody has followed them by hand.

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

The installer is `apps\desktop\src-tauri\target\release\bundle\nsis\Similia_0.1.0_x64-setup.exe`. It is large, about 310 MB, because it carries Microsoft WebView2 for a computer without internet.

## Install

1. Copy the setup file over and open it.
2. Windows says "Windows protected your PC", because the installer is not signed. Choose **More info**, then **Run anyway**.
3. Allow it to make changes. It needs that to let phones through the firewall, on Private networks only.
4. In Windows, open Settings, Network & internet, the Wi-Fi, and choose **Private network**.

Records are in `%APPDATA%\com.similia.desktop`, and their key is in Windows Credential Manager. **Copying that folder to another computer does not work without the key: use Backup in the app.** When uninstalling, leave "Delete the application data" unticked, or the records are gone.

## What has been checked

"GitHub" means the release app, installed from the finished installer and used in its own window on a GitHub Windows machine (Windows Server 2025), with invented patients, by [check.ts](check.ts). **No real PC has run it yet.**

| Check | Expected | State |
|---|---|---|
| Silent install | The program, the books and the firewall rules are there | GitHub |
| First start | Similia opens its window, empty, with sync running | GitHub |
| Close Similia and open it again | The PIN works and the records are there: the key survived | GitHub |
| Restart Windows, open Similia | The same | **to do on a real PC** |
| Credential Manager, Windows Credentials | An entry for `com.similia.desktop` | GitHub |
| `netsh advfirewall firewall show rule name="Similia sync"` | One rule: Domain, Private; TCP 47821. Gone after uninstalling. A second rule, "Similia discovery", is UDP 5353 | GitHub |
| Back up, then restore while the app is open | The records of the backup are back, also after the next start | GitHub, into a folder with a space and Hindi letters |
| Play a recording and jump around in it | Sound starts at once | GitHub: it plays and jumps, muted. **Hearing it: to do** |
| Uninstall, then install again | The program is gone, the records stay and open again | GitHub |
| Screen at 125% and 150% | Nothing is cut off | GitHub: Today only, with the sizes simulated. **The other pages: to do** |
| Change the network to Public, then Pair a phone | A red note says the network is Public | GitHub: the app knew the network was Public. **The note on screen: to do** |
| Pair a phone on a Private network | Works, and Windows asks nothing | GitHub: a stand-in phone on the same machine, which the firewall does not test. **A real phone: to do** |
| Open the setup file by hand | The SmartScreen and administrator questions are as described above | **to do on a real PC** |
| Install with the internet off, on a PC without WebView2 | Similia opens | **to do on a real PC** |
| A Windows user name with a space or Hindi letters, or without administrator rights | Similia opens and makes a backup | **to do on a real PC** |
| Print a prescription | Only the prescription, on A5 | **to do on a real PC** |

## Building without a Windows computer

[build-windows.yml](../../../.github/workflows/build-windows.yml) builds the installer on GitHub's Windows machines, then installs and uses it on a second one ([check.ts](check.ts)). It starts by hand only: **Actions, Windows installer, Run workflow**. The installer and the pictures are kept with the run for 3 days.

The installer for the trial came from [this run](https://github.com/Pranavraut033/similia-app/actions/runs/53144571928) on 1 January 2027: 308,785,103 bytes, SHA-256 `b430ddebfddd4013989170deb3397562e60de416d7ca215e07c8ab14fb55af9d`. Every build gives another checksum.
