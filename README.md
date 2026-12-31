# Just Simple Post Quantum Notes

Write a note in Obsidian Desktop and lock it with its own passphrase. The plugin is free, open source, and works offline without an account or subscription.

"Post Quantum" is a big name for a small plugin. I built this to make it easier for people who already use Obsidian to keep a few private notes encrypted on disk.

Use it for a handful of sensitive notes, such as passwords, backup codes, or recovery instructions. Each file has its own passphrase. You'll enter that passphrase every time you unlock the file, whether you're opening a different encrypted note or returning to one that has locked. That extra step makes the plugin a better fit for occasional access to secrets than for everyday notes across a vault.

You may have heard about recent discoveries in cryptography and the call to move faster toward post-quantum standards. While testing unreleased frontier AI models, researchers at OpenAI and Anthropic found weaknesses in some of the cryptography used on the internet. That work is part of why this project publishes its design and test results for others to review. [Joint statement on recent advances in cryptography](https://openai.com/index/joint-statement-recent-advances-cryptography/) · [Security notes and test scope](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/blob/main/SECURITY.md).

**This is an early preview.** Take time to test it thoroughly with fictitious data until you feel comfortable using it. Independent security review is still pending. Feedback on what works, what is confusing, and what needs more testing is welcome.

| Create a note | Unlock a note |
| :---: | :---: |
| <a href="docs/encrypted-note-create.png"><img src="docs/encrypted-note-create.png" width="280" alt="The encrypted note creation dialog showing the passphrase strength meter"></a> | <a href="docs/encrypted-note-unlock.png"><img src="docs/encrypted-note-unlock.png" width="350" alt="The encrypted note unlock screen with an empty passphrase field and a warning about losing the passphrase"></a> |

## Try an encrypted note

1. In the command palette, run "Just Simple Post Quantum Notes: Create encrypted note". Choose a file name you are comfortable leaving visible and set a passphrase of at least 20 characters. The plugin creates an empty `.md_` file.
2. Open the file, enter its passphrase, and choose "Unlock and edit". Write directly in the encrypted-note editor. It saves encrypted changes after you pause typing. Choose "Save changes" to start a save and keep editing.
3. Choose "Save & lock" to save pending changes and clear the editor. The command palette also has "Lock encrypted notes" for all open encrypted notes.

When you unlock a note, the editor uses Obsidian's "Default editing mode" under Settings → Editor. If the setting is unavailable, the editor uses "Live Preview". In "Live Preview", headings, bold and italic text, and lists are formatted while you write. Click a task checkbox to update it. Markdown markers appear on the line you are editing. "Source mode" shows the Markdown as written. Both modes save the same encrypted file.

## Choose when notes lock

Open Obsidian's settings, select "Just Simple Post Quantum Notes", and find "Locking". The two automatic lock settings work independently.

- "Lock after inactivity (seconds)" defaults to 30. Enter 60 for a one-minute timeout that works even while the note stays in focus. Editor activity resets the countdown. Enter 0 to turn off the timer and hide its bar.
- "Lock when the note loses focus" is on by default. It locks when you switch notes or tabs, leave the Obsidian window, or hide it.

For manual locking while a note is open, set the timer to 0 and turn off focus-based locking. Use "Save & lock" in the editor, "Lock" in a read-only legacy note, or "Lock encrypted notes" in the command palette. Closing a note always locks it.

## Choose a strong passphrase

**Memorize your passphrase and never share it.** Use a different one for each note. Anyone who knows the passphrase and has the encrypted file can open it. If you forget it, you lose access to the note.

Choose six or more words independently at random from a large word list. Then invent a story or mental image that means something to you and helps you remember those words in order. Avoid using details from your life or a favorite quote as the passphrase itself. [EFF guide to choosing and remembering random words](https://www.eff.org/files/2025/08/19/diceware.pdf).

Use a long, unpredictable passphrase. The 20-character minimum is a basic check. Anyone who gets a copy of the file can try guesses offline.

When you create a note, the passphrase meter checks for common words and patterns locally. Its labels, colored bars, and tips show how hard the phrase appears to guess. Personal information and familiar phrases can make a passphrase easier to guess than the meter estimates.

### Change a note's passphrase

1. Choose "Change passphrase" on the note's unlock screen or in its editor. From the editor, the plugin first saves and locks the note.
2. Enter the current passphrase, then the new one twice. The new passphrase has the same 20-character minimum and strength meter.
3. Keep the dialog open until it finishes. The plugin encrypts the whole note again with a key derived from the new passphrase, verifies the result, and only then replaces the file. If you cancel or something fails, the file stays as it was and opens with the current passphrase.

**Older copies keep the old passphrase.** Backups, sync history, and `V1-backup-….md_` files made before the change still open with it. If someone may know the old passphrase, delete those copies and treat the secrets in the note as exposed.

Changing the passphrase of a legacy (v1) note also saves it in the current format, without a v1 backup. Update the plugin to 0.5.0 or later on your other devices first.

## Why unlocking can take a while

Before opening a note, Argon2id turns your passphrase into a key. Each attempt uses 256 MiB of working memory and makes three passes through that memory. Someone who has a copy of your encrypted file must do that work for each passphrase they try. Trying many guesses in parallel takes more memory. A long, unpredictable passphrase still matters because a good guess can work on the first attempt.

In one local Obsidian test, the JavaScript implementation of Argon2id took about 23 seconds to unlock a note. The time varies by device and by whether Obsidian can use the native implementation. That measurement describes the test device. An attacker using optimized software and hardware may test guesses faster. [Plugin settings for Argon2id](SECURITY.md#cryptographic-construction) · [Argon2 specification](https://www.rfc-editor.org/rfc/rfc9106.html).

## What the encryption covers

The plugin writes the **note body** to disk as encrypted data. File names, locations, timestamps, and approximate sizes are visible. While the note is unlocked, its text is in editor memory. Software with access to the session can read it, and the operating system can copy memory to disk through paging, hibernation, or crash dumps. [Threat model](SECURITY.md#files-memory-and-threat-model).

The plugin uses Node's filesystem API to save encrypted `.md_` notes. It checks that the note's destination is inside the vault, writes and syncs an encrypted temporary file next to the note, then replaces the previous file. This is the direct filesystem access shown in Obsidian's review. [Save and recovery details](SECURITY.md#files-memory-and-threat-model).

While a note is unlocked on Windows or macOS, the plugin asks Obsidian Desktop to protect the entire window containing the note. Compatible Windows capture tools exclude the window or show it as black. Testing on a Mac is still pending, and macOS apps that use ScreenCaptureKit can still capture the window. An external camera, including a phone, can always photograph the screen. [Electron's capture protection](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows).

**For important secrets, I recommend a dedicated vault.** Keep this as its only community plugin and close other vaults before unlocking a note. A malicious plugin running in Obsidian can capture the passphrase you type or read the text while the note is unlocked. Using a dedicated vault this way reduces exposure to other plugins. [Obsidian plugin security](https://obsidian.md/help/plugin-security).

```mermaid
flowchart TD
    F["Encrypted note on disk"] --> U["Unlock in Obsidian"]
    P["Enter this note's passphrase"] --> U
    U --> E["Read or edit the note in memory"]
    E --> S["Encrypt the note before saving"]
    S --> F
    E --> L["Lock and clear the editor"]
```

Create the encrypted note before entering private content. Information previously saved in an ordinary `.md` note can remain readable in backups, sync history, trash, or Obsidian's File Recovery even after you remove the original.

## Backups and recovery

- Back up your encrypted `.md_` files. If you synchronize your vault, check that your sync tool includes these binary files.
- If a save to the original file fails, the plugin tries to save to an encrypted recovery copy. The editor shows its file name and continues saving to that copy while the note stays open. Open the copy with the original passphrase.
- If both writes fail, the unsaved changes stay in memory. Any enabled automatic locking still applies. If the note locks, enter its passphrase again to recover those changes and retry saving. Closing the note or losing the Obsidian process can lose edits that have yet to reach disk. [Forced-close test results](SECURITY.md#local-forced-close-testing).

## Copy and paste

You can paste into an unlocked note. The editor blocks copy and cut actions by default to prevent accidental copying.

To allow them, open Obsidian's settings, select "Just Simple Post Quantum Notes", and turn on "Allow copying and cutting while the file is unlocked and you are editing". Text you copy or cut can stay in your clipboard or clipboard history after the note locks. Other apps may read or sync it.

![The Allow copying and cutting setting in Obsidian, shown turned off with the clipboard security warning](docs/clipboard-setting.png)

## Encrypted note formats

Both formats use the `.md_` extension and a separate passphrase for each note. The plugin reads the format version from the file.

| Format | How it works | How to open it |
|---|---|---|
| Current (v2) | Argon2id derives a key from the passphrase and AES-256-GCM encrypts and authenticates the note body. All notes created with 0.5.0 use v2. | Version 0.5.0 or later can open and edit it. |
| Legacy (v1) | The format used by 0.4.4 combines Argon2id and AES-256-GCM with ML-KEM-1024 and HKDF. | Version 0.5.0 can open it read-only or migrate it. Version 0.4.4 can still open the original v1 file or its v1 backup. |

AES-256 already offers a substantial margin against known quantum attacks. A local note is unlocked with a single passphrase, so adding a public-key encapsulation mechanism does not make offline passphrase guesses more expensive. Argon2id and the choice of passphrase determine the cost of those guesses. The plugin keeps ML-KEM in its legacy reader for existing v1 files. [NIST guidance on AES](https://csrc.nist.gov/projects/post-quantum-cryptography/faqs) · [File format and threat model](SECURITY.md#cryptographic-construction).

### Migrate a note from 0.4.4

1. If you sync encrypted notes across devices, update the plugin to 0.5.0 or later on each device before migrating. Version 0.4.4 opens v1 files only.
2. Open the v1 note and enter its original passphrase. Choose "Unlock read-only" to read it in its existing format, or "Unlock and migrate" to convert it and start editing. Migration derives a key for each format, so it can take longer than a regular unlock.
3. Keep the note in focus until migration finishes. The plugin verifies the new encrypted data, keeps an exact encrypted copy of the v1 file beside the original, and replaces the original at the same path. A notice shows the path of the `V1-backup-….md_` file.

The migrated note and its backup both open with the original passphrase. Use the original path for future edits. The backup contains the note as it was at the time of migration. If migration reports an error, reopen the note to check its format before trying again.

## Install from GitHub

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/releases/latest). The v2 format and the locking options described above require 0.5.0 or later.
2. In your vault, place the three files in `.obsidian/plugins/just-simple-post-quantum-cipher/`. The `.obsidian` folder may be hidden in your file manager.
3. In Obsidian Desktop, enable community plugins for that vault and turn on "Just Simple Post Quantum Notes".

## Build and try it locally

You need Obsidian Desktop, Node.js 22.18 or later, and npm. From the repository directory, run:

```sh
npm ci
npm run check
```

Follow the same installation steps with the `main.js`, `manifest.json`, and `styles.css` files generated in `dist`.

## Security review and reports

[Format specification, threat model, and review scope](SECURITY.md) · [Report a vulnerability privately](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/security/advisories/new).

Thanks to [u/Ajreil](https://www.reddit.com/user/Ajreil/) for suggesting configurable locking and [u/latkde](https://www.reddit.com/user/latkde/) for questioning the use of ML-KEM for local notes.
