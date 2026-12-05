# Just Simple Post Quantum Notes

Write a note in Obsidian Desktop and lock it with its own passphrase. The plugin is free, open source, and works offline without an account or subscription.

Use it for private Markdown notes such as recovery instructions, backup codes, or personal records. You edit the note in Obsidian. The file on disk contains encrypted data.

"Post quantum" means the plugin uses cryptography designed to resist attacks from future quantum computers. Today's frontier AI models are already helping researchers find weaknesses in cryptography, and near-future models may uncover more. The plugin uses ML-KEM, one of the NIST post-quantum standards that OpenAI and Anthropic said were unaffected by the weaknesses they reported in December 2026. [Joint statement on recent advances in cryptography](https://openai.com/index/joint-statement-recent-advances-cryptography/).

**Status.** This is an early version for review and testing with fictitious data. Independent security review is pending. You can install the plugin manually from GitHub Releases.

## How a note stays locked

Each note has one passphrase. You can choose a different one for every file. The plugin asks for it each time you unlock a note and uses it to derive a key. Neither Obsidian nor this plugin saves the passphrase. If you lose or forget it, you cannot open the encrypted file.

```mermaid
flowchart TD
    F["Encrypted note on disk"] --> U["Unlock in Obsidian"]
    P["Enter this note's passphrase"] --> U
    U --> E["Read or edit the note in memory"]
    E --> S["Encrypt the note before saving"]
    S --> F
    E --> L["Lock and clear the editor"]
```

**ML-KEM-1024** protects material used to make the encryption key. **AES-256-GCM** encrypts the note and detects tampering. **Argon2id** makes each passphrase guess take time and memory. Someone who obtains the file can still try guesses offline, so use a strong passphrase made of randomly chosen words. [Technical details and standards](SECURITY.md#cryptographic-construction).

## Create, read, and edit a note

1. **Use a dedicated vault.** A vault is Obsidian's name for a folder of notes. Keep this as its only community plugin and close your other vaults before unlocking a note.
2. Open the command palette and run "Just Simple Post Quantum Notes: Create encrypted note". Choose a file name that you are comfortable leaving visible. Set a passphrase of at least 10 characters for this note and keep a copy somewhere separate and safe. A lost passphrase means losing access to the note.
3. Open the new `.mdx` file, enter its passphrase, and choose "Unlock and edit". The editor saves changes in encrypted form after you pause typing. Choose "Save changes" to save immediately and keep the note open.
4. Choose "Save & lock" when you finish. The editor saves pending changes and asks for your passphrase the next time you open it. The "Time to auto-lock and save" bar below the editor drains after each pause and refills when you type. The note locks after 30 seconds of inactivity. Use "Lock encrypted notes" in the command palette to lock every open encrypted note.

## Encrypt an existing note

Right-click a Markdown note in Obsidian and choose "Encrypt note…". The confirmation explains that the plugin will replace the `.md` file with an encrypted `.mdx` file. Existing backups and File Recovery snapshots may still contain readable Markdown.

The plugin writes the encrypted file before removing the original. If the original changes during encryption or cannot be removed, it is kept. The confirmation never replaces an existing `.mdx` file of the same name.

## Backups and recovery

- Back up your encrypted `.mdx` files and keep their passphrases separately. If you synchronize your vault, check that your sync tool includes `.mdx` files.
- If a change on disk prevents a save, the plugin tries to make an encrypted recovery copy. Open it with the original passphrase.
- A sudden shutdown can lose edits the plugin has yet to save. The previous saved version stays encrypted. [Forced-close test results](SECURITY.md#local-forced-close-testing).

## What the encryption covers

The contents of the note are encrypted on disk. File names, locations, and approximate sizes are visible. Ordinary Markdown files elsewhere in the vault follow Obsidian's normal storage rules.

While you read or edit an unlocked note, its text is in memory. Keep the computer and its Obsidian installation trusted, because other software with access to that session may be able to read what you enter or display. [Threat model](SECURITY.md#files-memory-and-threat-model) · [Obsidian plugin security](https://obsidian.md/help/plugin-security).

## Copy and paste

You can paste into an unlocked note. Copying and cutting are off by default.

To allow them, open Obsidian's settings, select "Just Simple Post Quantum Notes", and turn on "Allow copying and cutting while the file is unlocked and you are editing". Text you copy or cut can stay in your clipboard or clipboard history after the note locks. Other apps may read or sync it.

![The Allow copying and cutting setting in Obsidian, shown turned off with the clipboard security warning](docs/clipboard-setting.png)

## Install from GitHub

1. Download `main.js`, `manifest.json`, and `styles.css` from [GitHub Releases](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/releases).
2. In a dedicated test vault, place the three files in `.obsidian/plugins/just-simple-post-quantum-cipher/`. The `.obsidian` folder may be hidden in your file manager.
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
