# Security of Just Simple Post Quantum Notes

## Cryptographic construction

- **Argon2id v1.3** derives a key with 256 MiB of memory, 3 passes, 4 lanes, a random 128-bit salt, and a 256-bit output. These parameters are fixed in both file formats. The plugin uses Node's native Argon2id when available and `@noble/hashes` otherwise. A local Obsidian test using the JavaScript fallback took about 23 seconds to unlock. [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106.html).
- **AES-256-GCM** encrypts and authenticates the note content. The plugin uses Web Crypto with fresh random 96-bit nonces and 128-bit tags. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final).
- **ML-KEM-1024 and HKDF-SHA-512** are used by the v1 reader. It reconstructs the encapsulation key pair from the seed in the encrypted header, decapsulates the secret, and derives the AES-256 content key using that secret and the 256-bit secret salt in the header. [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) · [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html).

Anyone with a copy of a v1 or v2 file can verify passphrase guesses offline. In v1, the key derived from the passphrase decrypts an authenticated header containing the ML-KEM seed and the HKDF secret salt. In v2, the derived key decrypts and authenticates the content directly. The entropy of the passphrase and the cost of Argon2id determine resistance to those guesses.

Each note has one passphrase. Creating a note requires at least 20 characters. The plugin clears the passphrase and derived-key byte buffers it controls after use. The file formats and plugin implementation are pending independent review.

The creation dialog estimates guessability locally using zxcvbn-ts and bundled common, English, and Spanish dictionaries. The estimate does not change the key derivation or the minimum length check. The green rating uses a higher guess-count threshold than zxcvbn-ts's default top score. The meter makes no requests to external services.

Automated tests check the JavaScript implementation against the Argon2id vector in RFC 9106 section 5.3. A second test simulates Electron reporting native Argon2 as unsupported and compares the fallback output with an independently computed value using this file format's parameters.

## Binary format v2

| Bytes | Field |
|---:|---|
| 8 | ASCII `JSPQCIP` followed by `0x02` |
| 16 | Argon2id salt |
| 12 | AES-GCM nonce |
| 16 or more | Encrypted UTF-8 Markdown followed by the GCM tag |

The first 36 bytes are authenticated as associated data. A note gets a random salt on creation or migration. The derived 256-bit key is imported into Web Crypto as a non-extractable key, held while the note is unlocked and released on lock. Each save uses a fresh random nonce with that key.

## Binary format v1

| Bytes | Field |
|---:|---|
| 8 | ASCII `JSPQCIP` followed by `0x01` |
| 16 | Argon2id salt |
| 12 | Unlock-secret encryption nonce |
| 112 | Encrypted 64-byte ML-KEM seed and 32-byte HKDF secret salt, followed by the 16-byte GCM tag |
| 1568 | ML-KEM-1024 encapsulation |
| 12 | Note encryption nonce |
| 16 or more | Encrypted UTF-8 Markdown followed by its GCM tag |

The unlock-secret encryption authenticates the first 24 bytes of the file as associated data. The note encryption authenticates the first 1,728 bytes as associated data. The HKDF context label is the UTF-8 string `Just Simple Post Quantum Cipher v1 / note / AES-256-GCM`. The reader discards the ML-KEM private key and secret header bytes after decrypting the note.

Both formats limit Markdown to 2 MiB. The plugin rejects unsupported versions, incomplete envelopes, and authentication failures.

## Migration from v1 to v2

Opening a v1 note presents a read-only option and a separate migration action. Migration authenticates and decrypts v1 in memory, derives the v2 key with the same passphrase and a new salt, seals the original UTF-8 bytes, and verifies that the v2 ciphertext opens to those exact bytes.

The store syncs and checks the staged v2 file, writes and verifies an exact encrypted v1 backup beside the note, then replaces the source at the same path. It checks for changes to the source before backing up and again immediately before replacement. If migration is interrupted after the backup is written and before replacement, both the original v1 note and its backup are available. The process writes ciphertext to disk throughout.

## Passphrase change

Changing a passphrase authenticates and decrypts the note in memory with the current passphrase, derives a new key from the new passphrase and a new random salt, seals the original UTF-8 bytes as v2, and verifies that the new ciphertext opens to those exact bytes. A v1 note becomes v2 in the same step.

The store syncs and checks the staged file and replaces the source at the same path if it is unchanged. Cancellation or an error before replacement leaves the source as it was. The plugin leaves no copy sealed with the previous passphrase. Copies made earlier, including backups, sync history, and v1 migration backups, still open with it. Data remnants on the storage device are outside the plugin's control.

## Files, memory, and threat model

- On save, the plugin creates a temporary file with restrictive permissions and writes encrypted bytes to it. After writing and syncing the temporary file, it replaces the previous file with `rename`. Initial creation uses a hard link to publish the complete file without replacing an existing file of the same name. This requires a local file system that supports hard links, such as NTFS. Recovery copies created by the plugin are encrypted.
- Forced termination can leave an encrypted temporary file and lose edits that have yet to be saved. Conflict detection checks the original file just before replacing it. An external edit that lands between the check and the replacement can escape detection.
- After a failed save to the original file, the editor attempts to write an encrypted recovery copy. Once that copy is written, the editing session reuses it for subsequent saves with the same conflict check used on the original. The editor reports the copy's path.
- A manual lock waits for the latest edits to be written to the original file or a recovery copy. If the editor cannot encrypt or write the changes, it keeps them in memory and displays a warning. If enabled, the inactivity timer keeps running.
- When enabled, reaching the inactivity deadline or losing focus immediately removes the editor from the view and starts a lock. Focus loss includes changing the active tab, leaving the Obsidian window, and hiding it. If the writes fail, a sealed draft with the latest changes stays in memory. If sealing itself fails, the draft text stays in memory until the user enters the original passphrase again. Renaming a note while its view remains open preserves the draft. The editor and its key buffers are cleared after either save outcome. Navigation, teardown, or process termination can still discard changes that have yet to reach disk.
- The plugin's editor view uses its own save path. Plaintext is present in editor memory, including the undo history during editing. Locking destroys the editor view and clears the key buffers controlled by the plugin. JavaScript and Web Crypto manage other internal copies.
- The inactivity timer defaults to 30 seconds and focus-based locking defaults to on. The user can set the duration, turn off the timer, or turn off focus-based locking independently. Editor activity resets an enabled timer. With both options off, an open note stays unlocked until manually locked or closed.
- The operating system can page memory, hibernate, or produce memory dumps. A compromised process or malicious plugin with access to the session can try to capture input or visible content. A dedicated vault reduces exposure while sharing Obsidian's execution environment. [Obsidian plugin security](https://obsidian.md/help/plugin-security).
- The clipboard setting controls copy and cut events in the editor. When enabled, text can persist in the system clipboard or its history after locking, and other apps may read or sync it.
- File names, locations, timestamps, and approximate sizes are visible. Authenticated encryption detects modifications to the file. An attacker with write access can delete it or restore a previously valid encrypted version.
- Encrypted notes use `.md_`. Passphrase recovery is outside the current scope.
- The plugin creates empty encrypted `.md_` files and leaves ordinary `.md` notes to Obsidian. Backups, sync history, trash, cached metadata, and File Recovery snapshots can retain readable data from ordinary Markdown notes.

## Local forced-close testing

### December 6, 2026

Two tests terminated only the Obsidian renderer while editing fictitious `.md_` notes in `@Nexus-dev` on Windows, using the code prepared for release 0.3.0. File Recovery was enabled. The main process survived each termination and was restarted to reopen the test vault.

The tested `main.js` matches the published 0.3.0 asset from commit [`83b7d2857392dd87f2ea7aa91464f965ea5c6103`](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/commit/83b7d2857392dd87f2ea7aa91464f965ea5c6103). These results cover that build.

| When the renderer terminated | Result |
|---|---|
| Before autosave, with an unsaved edit in the editor | The previous version decrypted to the original content. The pending edit was lost. |
| During "Save & lock", after the temporary file was written and synced, with replacement paused | The editor was still waiting for the save. The original file remained intact. The 1,858-byte temporary file authenticated and decrypted to the version with the pending edit. |

Both encrypted notes reopened in the locked view after restarting. The scan found zero matches for the two test markers or the fictitious passphrase in UTF-8 or UTF-16LE across 7,677 readable files in the vault, Obsidian's profile, and user temporary files modified during the test. Three profile files were unreadable. Decoded IndexedDB inspection found zero matches in 2,810 cache records and 16 File Recovery records. No crash dump was created. Paging and hibernation files were outside the scope of the scan.

### December 5, 2026

These are historical results from version 0.1.1. Two forced terminations targeted the Obsidian renderer editing fictitious notes in `@Nexus-dev` on Windows. The main process and a separate Obsidian window stayed active. File Recovery was enabled.

| When the renderer terminated | Result |
|---|---|
| With the edit visible, before autosave | The previous encrypted version remained readable with the test passphrase. The pending edit was lost. |
| After writing and syncing the temporary file, with replacement paused by the test | The previous version remained intact. The test authenticated and decrypted the 1,863-byte temporary file and confirmed that it held the edit. |

The scan looked for both markers and the test passphrase in UTF-8 and UTF-16LE. It found zero matches across 7,641 readable files in the vault, in the Obsidian profile, and in user temporary files modified during the test. Five lock files and two open cookie files could not be read. The test also inspected decoded IndexedDB records for the vault. The cache contained 2,788 records, two references to the fixture file names, and zero matches for the test content. The recovery database was empty. After restarting the renderer, the note view was locked.

The test produced no memory dump. Paging, hibernation, platform-generated memory dumps, and the general decoding of compressed or transformed bytes were outside this test's scope. The additional IndexedDB check inspected the records returned by Obsidian's browser storage API.

The local code review added a focus and request check during unlock and an envelope format check before disk writes. Automated tests cover incorrect passphrases, tampering, cancellation, preserving the previous version in a conflict, and ML-KEM-1024 interoperability with Node. `npm audit` reported zero known vulnerabilities for the installed dependencies at the time. The file format and implementation are pending independent review.

## Report a security issue privately

Use the [private vulnerability reporting form](https://github.com/DavidHurtadoAI/just-simple-post-quantum-notes/security/advisories/new) for suspected security issues. Include the commit or plugin version, the Obsidian version, the operating system, and steps to reproduce the issue with fictitious data. Keep passwords, private notes, and encrypted files with real data out of your report.

## Independent review scope

For a review of a specific commit, start with this specification and `src/crypto.ts` for the cryptographic composition and parameters, `src/storage.ts` for persistence and conflict recovery, and `src/view.ts` for plaintext lifetime and locking. Run `npm ci` and `npm run check` with synthetic data. Report which commit, code paths, and operating system you reviewed, and which questions remain open.
