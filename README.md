# Just Simple Post Quantum Notes

"Post quantum" means the plugin uses cryptography designed to resist attacks from future quantum computers. Today's frontier AI models are already helping researchers find weaknesses in cryptography, and near-future models may uncover more. The plugin uses ML-KEM, one of the NIST post-quantum standards that OpenAI and Anthropic said were unaffected by the weaknesses they reported in December 2026. [Joint statement on recent advances in cryptography](https://openai.com/index/joint-statement-recent-advances-cryptography/).

Write a note in Obsidian Desktop and lock it with its own passphrase. The plugin is free, open source, and works offline without an account or subscription.

Use it for private Markdown notes such as recovery instructions, backup codes, or personal records. You edit the note in Obsidian. The file on disk contains encrypted data.

**Status.** This is an early version for review and testing with fictitious data. Independent security review is pending. The source is available here and the plugin is currently installed from a local build.

## How a note stays locked

Each note has one passphrase. You can choose a different one for every file. The plugin asks for it each time you unlock a note and uses it to derive a key. The passphrase itself is never written to the file or saved in plugin settings.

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
2. Open the command palette and run "Just Simple Post Quantum Notes: Create encrypted note". Choose a file name that you are comfortable leaving visible. Set a passphrase for this note and keep a copy somewhere separate and safe. A lost passphrase means losing access to the note.
3. Open the new `.jspq` file, enter its passphrase, and choose "View for 10 seconds" or "Edit". The editor saves changes in encrypted form after you pause typing and when the note locks. You can also choose "Save encrypted note".
4. Choose "Lock" when you finish. The note also locks when you switch tabs, when the window loses focus, or after 30 seconds of inactivity while editing. You can use "Lock encrypted notes" from the command palette to lock every open encrypted note.

## Backups and recovery

- Back up your `.jspq` files and keep their passphrases separately. If you synchronize your vault, check that your sync tool includes this file extension.
- If a change on disk prevents a save, the plugin tries to make an encrypted recovery copy. Open it with the original passphrase.
- A sudden shutdown can lose edits the plugin has yet to save. The previous saved version stays encrypted. [Forced-close test results](SECURITY.md#local-forced-close-testing).

## What the encryption covers

The contents of the note are encrypted on disk. File names, locations, and approximate sizes are visible. Ordinary Markdown files elsewhere in the vault follow Obsidian's normal storage rules.

While you read or edit an unlocked note, its text is in memory. Keep the computer and its Obsidian installation trusted, because other software with access to that session may be able to read what you enter or display. [Threat model](SECURITY.md#files-memory-and-threat-model) · [Obsidian plugin security](https://obsidian.md/help/plugin-security).

## Build and try it locally

You need Obsidian Desktop, Node.js 22.18 or later, and npm. From the repository directory, run:

```sh
npm ci
npm run check
```

Copy the contents of `dist` into `.obsidian/plugins/just-simple-post-quantum-cipher/` in a dedicated test vault. The `.obsidian` folder may be hidden in your file manager. In Obsidian, enable community plugins for that vault and turn on "Just Simple Post Quantum Notes". Use fictitious data in the review build.

## Security review and reports

[Format specification, threat model, and review scope](SECURITY.md) · [Report a vulnerability privately](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/security/advisories/new).
