# Just Simple Post Quantum Notes

Write a note in Obsidian Desktop and lock it with its own passphrase. The plugin is free, open source, and works offline without an account or subscription.

I built this to make it easier for people who already use Obsidian to keep a few private notes encrypted on disk. Try it with a made-up recovery checklist. Write a few lines, lock the note, and open it again with its own passphrase.

While testing unreleased frontier AI models, researchers at OpenAI and Anthropic found weaknesses in some of the cryptography used on the internet. That work is part of why this project publishes its design and test results for others to review. [Joint statement on recent advances in cryptography](https://openai.com/index/joint-statement-recent-advances-cryptography/) · [Security notes and test scope](SECURITY.md).

**This is an early preview.** Take time to test it thoroughly with fictitious data until you feel comfortable using it. Independent security review is still pending. Feedback on what works, what is confusing, and what needs more testing is welcome.

## Try an encrypted note

1. Use a dedicated test vault with this as its only community plugin. Close other vaults before unlocking a note.
2. In the command palette, run "Just Simple Post Quantum Notes: Create encrypted note". Choose a file name you are comfortable leaving visible and set a passphrase of at least 20 characters. The plugin creates an empty `.md_` file.
3. Open the file, enter its passphrase, and choose "Unlock and edit". Write directly in the encrypted-note editor. It saves encrypted changes after you pause typing. Choose "Save changes" to start a save and keep editing.
4. Choose "Save & lock" to save pending changes and clear the editor. Switching tabs, leaving Obsidian, or hiding its window immediately hides the note and starts locking it. The "Time to auto-lock and save" bar shows the 30-second inactivity timer, which resets when you type. The command palette also has "Lock encrypted notes" for all open encrypted notes.

Each note has its own passphrase, which you enter each time you unlock it. Keep a copy of it somewhere safe and separate from the file. Losing the passphrase means losing access to the note.

## Choose a strong passphrase

Use a long, unpredictable passphrase. The 20-character minimum is a basic check. A familiar sentence can still be easy to guess. Choose six or more words independently at random from a large word list. Anyone who gets a copy of the file can try guesses offline. Argon2id makes each guess cost time and memory. [EFF guide to random passphrases](https://ssd.eff.org/module/creating-strong-passwords).

## What the encryption covers

The plugin writes the **note body** to disk as encrypted data. File names, locations, timestamps, and approximate sizes are visible. While the note is unlocked, its text is in editor memory. Other plugins or software with access to the session can read it, and the operating system can copy memory to disk through paging, hibernation, or crash dumps. [Threat model](SECURITY.md#files-memory-and-threat-model) · [Obsidian plugin security](https://obsidian.md/help/plugin-security).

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

- Back up your encrypted `.md_` files and keep their passphrases separately. If you synchronize your vault, check that your sync tool includes these binary files.
- If a save to the original file fails, the plugin tries to save to an encrypted recovery copy. The editor shows its file name and continues saving to that copy while the note stays open. Open the copy with the original passphrase.
- If both writes fail, the unsaved changes stay in memory. When the note locks because you left it or its window became hidden, enter its passphrase again to recover those changes and retry saving. Closing the note or losing the Obsidian process can lose edits that have yet to reach disk. [Forced-close test results](SECURITY.md#local-forced-close-testing).

## Copy and paste

You can paste into an unlocked note. The editor blocks copy and cut actions by default to prevent accidental copying.

To allow them, open Obsidian's settings, select "Just Simple Post Quantum Notes", and turn on "Allow copying and cutting while the file is unlocked and you are editing". Text you copy or cut can stay in your clipboard or clipboard history after the note locks. Other apps may read or sync it.

![The Allow copying and cutting setting in Obsidian, shown turned off with the clipboard security warning](docs/clipboard-setting.png)

## Post-quantum cryptography

AES-256-GCM encrypts and authenticates the note. The file format also uses ML-KEM-1024, a NIST-standardized key encapsulation mechanism designed to resist attacks from future quantum computers. The passphrase protects all the key material needed to open the file. [NIST standard for ML-KEM](https://csrc.nist.gov/pubs/fips/203/final) · [How the file format works](SECURITY.md#cryptographic-construction).

## Install from GitHub

1. Download `main.js`, `manifest.json`, and `styles.css` from [the 0.3.1 GitHub preview](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/releases/tag/0.3.1).
2. In a dedicated test vault, place the three files in `.obsidian/plugins/just-simple-post-quantum-cipher/`. The `.obsidian` folder may be hidden in your file manager.
3. In Obsidian Desktop, enable community plugins for that vault and turn on "Just Simple Post Quantum Notes".

The 0.3.1 preview opens `.md_` notes. The [0.2.0 preview](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/releases/tag/0.2.0) is available for existing `.mdx` notes.

## Build and try it locally

You need Obsidian Desktop, Node.js 22.18 or later, and npm. From the repository directory, run:

```sh
npm ci
npm run check
```

Follow the same installation steps with the `main.js`, `manifest.json`, and `styles.css` files generated in `dist`.

## Security review and reports

[Format specification, threat model, and review scope](SECURITY.md) · [Report a vulnerability privately](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/security/advisories/new).
