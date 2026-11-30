using System;
using System.Collections.Generic;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

// Kept compatible with the .NET Framework 4.x compiler included with Windows.
// The same RunFromEnvironment method can be called by PowerShell Add-Type.
public static class PsporePrivateStorage
{
    public static int Main()
    {
        return RunFromEnvironment();
    }

    public static int RunFromEnvironment()
    {
        try
        {
            string action = Environment.GetEnvironmentVariable("PSPORE_PRIVATE_STORAGE_ACTION");
            string path = Environment.GetEnvironmentVariable("PSPORE_PRIVATE_STORAGE_PATH");
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                if (identity.User == null) throw new InvalidOperationException("Cannot obtain the current user SID");
                return new Verification(identity.User).Run(action, path);
            }
        }
        catch (Exception error)
        {
            string message = error.GetBaseException().Message;
            Console.Error.WriteLine("PSPORE_STORAGE_ERROR:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(message)));
            return 1;
        }
    }

    private sealed class Verification
    {
        private const string LocalSystem = "S-1-5-18";
        private const string Administrators = "S-1-5-32-544";
        private const string TrustedInstaller = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
        private const string CreatorOwner = "S-1-3-0";
        private const int AncestorMutation = 0x50000000 | (int)(
            FileSystemRights.WriteData | FileSystemRights.WriteExtendedAttributes |
            FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.WriteAttributes |
            FileSystemRights.Delete | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership);

        private static readonly Regex DrivePath = new Regex(@"^[a-zA-Z]:\\", RegexOptions.CultureInvariant);
        private static readonly Regex ReservedName = new Regex(
            @"^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(\.|$)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly char[] InvalidFileNameChars = Path.GetInvalidFileNameChars();
        private readonly SecurityIdentifier user;
        private readonly HashSet<string> protectedSids;
        private readonly HashSet<string> ancestorSids;
        private readonly HashSet<string> verified = new HashSet<string>(StringComparer.Ordinal);
        private readonly HashSet<string> drives = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private DirectorySecurity creationAcl;

        public Verification(SecurityIdentifier user)
        {
            this.user = user;
            protectedSids = new HashSet<string>(new[] { user.Value, LocalSystem, Administrators }, StringComparer.Ordinal);
            ancestorSids = new HashSet<string>(protectedSids, StringComparer.Ordinal);
            ancestorSids.Add(TrustedInstaller);
        }

        public int Run(string action, string target)
        {
            switch (action)
            {
                case "prepare":
                    PrepareHome(target);
                    return 0;
                case "directory":
                    RequireDirectory(target);
                    return 0;
                case "file-destination":
                    ValidateDrivePath(target);
                    RequireDirectory(Path.GetDirectoryName(target));
                    AssertPath(target, true, false);
                    return 0;
                case "file":
                    return AssertPath(target, true, false) ? 0 : 3;
                default:
                    throw new InvalidOperationException("Unsupported pSpore private storage operation");
            }
        }

        private void PrepareHome(string target)
        {
            creationAcl = new DirectorySecurity();
            creationAcl.SetOwner(user);
            creationAcl.SetAccessRuleProtection(true, false);
            foreach (string sid in protectedSids)
            {
                creationAcl.AddAccessRule(new FileSystemAccessRule(
                    new SecurityIdentifier(sid), FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
            }

            AssertPath(target, false, true);
            foreach (string directory in new[] { "run", "credentials", "state", @"state\pi", "plugins" })
                AssertPath(Path.Combine(target, directory), false, false);
            foreach (string file in new[]
            {
                "config.json", @"run\daemon.lock", @"run\endpoint.json", @"run\daemon.transport.json",
                @"run\daemon.log", @"run\on-demand.service", @"run\logon-task", @"state\resource-trust.json",
                @"state\pi\auth.json", @"state\pi\models.json"
            })
                AssertPath(Path.Combine(target, file), true, false);

            string credentials = Path.Combine(target, "credentials");
            if (AssertPath(credentials, false, false)) AssertCredentialTree(credentials);
        }

        private void RequireDirectory(string path)
        {
            if (!AssertPath(path, false, false))
                throw new DirectoryNotFoundException("Directory does not exist: " + path);
        }

        private static void ValidateDrivePath(string path)
        {
            if (string.IsNullOrEmpty(path) || !DrivePath.IsMatch(path) || path.Substring(2).Contains(":"))
                throw new InvalidOperationException("Local drive path required: " + path);
        }

        private static void ValidateComponent(string component)
        {
            if (component.IndexOfAny(InvalidFileNameChars) >= 0 ||
                component.EndsWith(".", StringComparison.Ordinal) ||
                component.EndsWith(" ", StringComparison.Ordinal) ||
                ReservedName.IsMatch(component))
            {
                throw new InvalidOperationException("Unsupported Windows path component: " + component);
            }
        }

        private bool AssertPath(string path, bool file, bool create)
        {
            ValidateDrivePath(path);
            string root = Path.GetPathRoot(path);
            if (!drives.Contains(root))
            {
                DriveInfo drive = new DriveInfo(root);
                if (drive.DriveType != DriveType.Fixed || !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("A local fixed NTFS drive is required: " + path);
                drives.Add(root);
            }
            string[] components = path.Substring(root.Length).Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
            if (components.Length == 0) throw new InvalidOperationException("The drive root cannot be a pSpore path");

            string item = root;
            for (int i = -1; i < components.Length; i++)
            {
                if (i >= 0)
                {
                    ValidateComponent(components[i]);
                    item = Path.Combine(item, components[i]);
                }
                bool privatePath = i == components.Length - 1;
                bool directory = !privatePath || !file;
                string check = CacheKey(item, directory, privatePath);
                if (verified.Contains(check)) continue;
                FileAttributes? attributes = GetAttributes(item);
                if (!attributes.HasValue)
                {
                    if (!create) return false;
                    // The protected ACL is assigned when the directory is created.
                    Directory.CreateDirectory(item, creationAcl);
                    attributes = File.GetAttributes(item);
                }
                bool isDirectory = (attributes.Value & FileAttributes.Directory) != 0;
                if ((attributes.Value & FileAttributes.ReparsePoint) != 0 || isDirectory != directory)
                    throw new InvalidOperationException("Unexpected file type or reparse point: " + item);
                AssertAcl(item, directory, privatePath);
                verified.Add(check);
                if (privatePath) verified.Add(CacheKey(item, directory, false));
            }
            return true;
        }

        private static string CacheKey(string path, bool directory, bool privatePath)
        {
            return (directory ? "d" : "f") + (privatePath ? "p" : "a") + path;
        }

        private static FileAttributes? GetAttributes(string path)
        {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        private void AssertCredentialTree(string directory)
        {
            foreach (string item in Directory.EnumerateFileSystemEntries(directory))
            {
                ValidateComponent(Path.GetFileName(item));
                FileAttributes? attributes = GetAttributes(item);
                if (!attributes.HasValue) continue;
                if ((attributes.Value & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidOperationException("Unexpected reparse point: " + item);
                bool isDirectory = (attributes.Value & FileAttributes.Directory) != 0;
                AssertAcl(item, isDirectory, true);
                if (isDirectory) AssertCredentialTree(item);
            }
        }

        private void AssertAcl(string path, bool directory, bool privatePath)
        {
            FileSystemSecurity acl = directory
                ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Owner | AccessControlSections.Access)
                : File.GetAccessControl(path, AccessControlSections.Owner | AccessControlSections.Access);
            RawSecurityDescriptor descriptor = new RawSecurityDescriptor(acl.GetSecurityDescriptorBinaryForm(), 0);
            HashSet<string> allowed = privatePath ? protectedSids : ancestorSids;
            if (descriptor.Owner == null || !allowed.Contains(descriptor.Owner.Value) || descriptor.DiscretionaryAcl == null)
                throw new InvalidOperationException("Untrusted owner or missing DACL on " + path);
            foreach (GenericAce raw in descriptor.DiscretionaryAcl)
            {
                if (raw.AceType == AceType.AccessDenied) continue;
                CommonAce ace = raw as CommonAce;
                if (raw.AceType != AceType.AccessAllowed || ace == null)
                    throw new InvalidOperationException("Unsupported DACL entry on " + path);
                bool inheritedOnly = (ace.AceFlags & AceFlags.InheritOnly) != 0;
                string sid = ace.SecurityIdentifier.Value;
                if (allowed.Contains(sid) || (inheritedOnly && sid == CreatorOwner)) continue;
                if ((privatePath && ace.AccessMask != 0) ||
                    (!privatePath && !inheritedOnly && (ace.AccessMask & AncestorMutation) != 0))
                {
                    throw new InvalidOperationException("DACL permits access by another Windows account on " + path);
                }
            }
        }
    }
}
