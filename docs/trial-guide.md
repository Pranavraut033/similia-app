# Trying Similia

For the two people who try it first. **Invented patients only.** This is a test version: do not write down anything about a real person yet.

You need an Android phone or tablet (Android 10 or newer), a Windows 10 or 11 computer, and one Wi-Fi network for all of them. An iPad or iPhone will not work.

> The Windows installer was built and checked on a GitHub Windows machine, not on a real PC ([what was checked](../apps/desktop/windows/README.md#what-has-been-checked)). Everything except sync also works without the computer.

## 1. Phone or tablet

1. Copy the app file (`app-release.apk`, or `Similia-test.apk` if it was renamed) to the phone, for example over USB, and open it.
2. Android asks whether this app may install apps. Allow it, then choose **Install**. If Play Protect warns, choose **More details**, then **Install anyway**: the app did not come from a store.
3. Open Similia, choose the language and **Start a new clinic**. Invent a registration number, and pick a PIN of 4 to 8 digits that you will remember.
4. In **Clinic**, **Clinic details**, invent an address. Prescriptions print only once it is there.

Screenshots are blocked on purpose.

## 2. Windows computer

1. Open the setup file, `Similia_0.1.0_x64-setup.exe`. Windows says **"Windows protected your PC"** because the file is not signed. Choose **More info**, then **Run anyway**. If the browser holds the download back, choose to keep it. If Windows blocks the file and offers no **Run anyway** (Smart App Control on some Windows 11 computers), stop and tell whoever sent you the file. Do not turn the protection off.
2. Allow it to make changes. It needs that to let your phone through the firewall.
3. In Windows, open **Settings, Network & internet, Wi-Fi**, your network, and choose **Private network**. On a Public network the phone cannot connect.
4. If Windows asks whether Similia may use the network, tick **Private networks** only and allow it.
5. Open Similia and choose **Take over the clinic from a phone**. It shows a square code.

## 3. Connect them

1. On the phone that has the admin PIN: **Clinic, Sync and devices, Scan**. Hold it over the code. The code works for two minutes.
2. Wait for "Both have the same records". Sign in on the computer with the same PIN.
3. For a tablet or another phone: on the computer open **Sync**, say who will use the device, and show a new code. On the new device choose **Join a clinic from the computer**. The admin can sign in only on a device that was added as the admin's.

The app syncs by itself when you sign in, after you close a visit, and every few minutes while it is open and the computer is reachable. Press **Sync now** when you want the newest records at once. Phone and tablet meet only through the computer, so sync the one you wrote on first, then the other.

If it does not connect: is Similia open on the computer, are both on the same Wi-Fi and not a guest network, is the network Private? The computer's address is shown under **Sync** and can be typed in on the phone.

## 4. Things to try

- Add a patient in one line: `Ravi Example 41 m`.
- Start a visit and write what the patient says, line by line. Ask, tick consent, and record. Turn the screen off and on again. Mark a moment and replay it.
- Prescribe in one line: `Lyc 200 4 pills twice daily 5 days`. **Read the label it makes before you add it.** What it is not sure of, it asks for.
- Print it, then change it and print the old one. The old one says it was replaced.
- Charge, take part of the money, and look at the balance.
- Change the same patient's details on the phone and on the computer before syncing. Similia keeps both and asks.

Write down every moment you hesitated or had to guess. That helps more than a list of faults.

## 5. Backup

**Clinic, Backup:** type a passphrase of 10 characters or more twice, then save the file, for example to Google Drive. Nobody can recover a forgotten passphrase. It is also the only way back in if the admin PIN is forgotten.

When a patient withdraws consent, their recordings are deleted from each device at its next sync. A backup made earlier still holds them.

**This version will not update to the real one.** Android has to remove it first, and that erases its records. That is one more reason to keep only invented patients in it.

## What to know

- Recordings stay recordings unless you install a speech model under **Clinic, Speech model** (190 to 574 MB, once, over the internet). Nobody has measured how well it understands Marathi, Gujarati or Hindi.
- Searching for symptoms in Kent's repertory often finds nothing or shows broken text: the scan it comes from is poor. Look things up in the printed book.
- The Hindi on the screens was written by a machine. Note what sounds wrong.
- To take a device out, remove it on the computer under **Sync**. What is already on it stays there, locked.
