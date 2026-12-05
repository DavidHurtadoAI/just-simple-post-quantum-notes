# Security of Just Simple Post Quantum Notes 0.2.0

## Cryptographic construction

- **ML-KEM-1024** is the highest-strength parameter set specified by [NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final). Each save encapsulates a fresh secret with the note's public key. The implementation uses `@noble/post-quantum`. [NIST SP 800-227](https://csrc.nist.gov/pubs/sp/800/227/final) describes how KEMs work with symmetric encryption.
- **AES-256-GCM** encrypts and authenticates the note content and the unlock secret. The plugin uses Web Crypto with random 96-bit nonces and 128-bit tags. NIST suggests AES-256-GCM as a symmetric option in its [post-quantum guidance](https://csrc.nist.gov/projects/post-quantum-cryptography/faqs). [SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final).
- **Argon2id v1.3** derives the unlock key with 256 MiB of memory, 3 passes, 4 lanes, a random 128-bit salt, and a 256-bit output. These parameters are fixed in the v1 file format. The plugin uses Node's native Argon2id when available and `@noble/hashes` with the same parameters otherwise. Derivation can take several seconds in Electron. [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106.html).
- **HKDF-SHA-512** derives the AES-256 content key using the encapsulated secret and a separate, random 256-bit secret salt. This ties content encryption to the unlock secret even if the public key were known. [RFC 5869, section 3.1](https://www.rfc-editor.org/rfc/rfc5869.html#section-3.1).

An attacker with a copy of the file can test passphrase guesses offline. The strength of the passphrase and the cost of Argon2id determine the resistance to that attack. ML-KEM-1024 protects the encapsulation step. Its security category applies to the KEM. The composition of these standard primitives is pending independent review.

Each note has one passphrase that the user enters at creation and unlock. The plugin clears the passphrase buffer it controls after deriving the key. It stores the Argon2id salt and the encrypted unlock secret in the file, which makes offline verification of guesses possible.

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

The unlock-secret encryption authenticates the first 24 bytes of the file as associated data. The note encryption authenticates the first 1,728 bytes as associated data. The HKDF context label is the UTF-8 string `Just Simple Post Quantum Cipher v1 / note / AES-256-GCM`. The original internal label is part of the v1 format and allows existing files to remain readable. The format limits Markdown to 2 MiB. The plugin rejects unsupported versions, incomplete envelopes, and authentication failures.

The plugin preserves the encrypted unlock header when editing and generates a new encapsulation, content key, and nonce on each save. It reconstructs the ML-KEM private key when opening the file and discards it after decapsulation. The secret HKDF salt needed to save remains in memory during the editing session.

## Files, memory, and threat model

- On save, the plugin creates a temporary file with restrictive permissions and writes encrypted bytes to it. After writing and syncing the temporary file, it replaces the previous file with `rename`. Initial creation uses a hard link to publish the complete file without replacing an existing file of the same name. This requires a local file system that supports hard links, such as NTFS. Recovery copies created by the plugin are encrypted.
- Forced termination can leave an encrypted temporary file and lose edits that have yet to be saved. Conflict detection checks the original file just before replacing it. An external edit that lands between the check and the replacement can escape detection.
- The plugin's editor view uses its own save path. Plaintext is present in editor memory, including the undo history during editing. Locking destroys the editor view and clears the key buffers controlled by the plugin. JavaScript and Web Crypto manage other internal copies.
- Opening an encrypted note starts a 30-second inactivity timer. Editor activity resets it. Switching tabs or losing window focus can leave a note unlocked until the timer expires.
- The operating system can page memory, hibernate, or produce memory dumps. A compromised process or malicious plugin with access to the session can try to capture input or visible content. A dedicated vault reduces exposure while sharing Obsidian's execution environment. [Obsidian plugin security](https://obsidian.md/help/plugin-security).
- File names, locations, timestamps, and approximate sizes are visible. Authenticated encryption detects modifications to the file. An attacker with write access can delete it or restore a previously valid encrypted version.
- Encrypted notes use `.mdx`. Passphrase recovery and passphrase changes are outside the current scope.
- Converting an existing Markdown note writes an encrypted `.mdx` before removing the original `.md`. The plugin checks for changes to the original before writing the new file and again before removal. A simultaneous external write between the final check and removal can escape detection. Earlier backups, cached metadata, and File Recovery snapshots of the source remain outside the encrypted storage.

## Local forced-close testing

On December 5, 2026, two forced terminations targeted the Obsidian renderer editing fictitious notes in `@Nexus-dev` on Windows. The main process and a separate Obsidian window stayed active. File Recovery was enabled. These tests ran on version 0.1.1.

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
