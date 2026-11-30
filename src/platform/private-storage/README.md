# Windows x64 private storage helper

`PsporePrivateStorage.c` implements pSpore's Windows private-storage checks through native Win32 APIs. The helper checks the current Windows user SID, local NTFS volumes, owners, DACLs and reparse points. New private directories receive their protected DACL as part of creation.

The native AMD64 executable targets Windows 10 22H2. npm and the portable ZIP ship the same verified files under `dist/platform/private-storage/`. The build checks the source digest with LF line endings, the executable digest and size, and the PE32+ header, including the absence of a CLR directory.

From the repository root, run `python3 scripts/windows/rebuild-private-storage.py` on macOS ARM64 or Linux x64/ARM64 to build twice in separate private directories and verify the shipped bytes. The script downloads the official Zig 0.15.2 archive and verifies its pinned SHA-256 before extraction. Pass `--toolchain-archive <archive>` to verify and use a local copy of that archive. The normal npm build uses the checked-in files directly.

For a source update, pass `--output <private-candidate-directory>` and review the resulting manifest and PE before replacing the pinned assets.

Node invokes the bundled executable by absolute path after checking its SHA-256. A missing, modified, blocked or failed executable prevents access to the private storage.
