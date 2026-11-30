# Windows x64 private storage helper

`PsporePrivateStorage.cs` implements pSpore's Windows private-storage checks through the system .NET Framework. The helper checks the real Windows user SID, NTFS volume, owners, DACLs and reparse points. New private directories receive their protected DACL as part of creation.

The AMD64 executable targets .NET Framework 4.8, included in Windows 10 22H2. npm and the portable ZIP both ship the same verified files under `dist/platform/private-storage/`. The build checks the source digest using LF line endings and verifies the PE architecture and executable digest before copying the asset.

From the repository root, use `python3 scripts/windows/rebuild-private-storage.py` to build twice in separate private directories and verify the shipped bytes. For a deliberate source update, use `--output <private-candidate-directory>` and review the resulting manifest and PE before replacing the pinned asset. The script pins and verifies Roslyn, reference assemblies, and a portable .NET build runtime. The normal npm build reads only the checked-in files.

At runtime Node invokes the exact bundled executable by absolute path. A missing, modified, blocked or failed executable prevents access to the private storage. The verifier never retries the operation using a different execution host.
