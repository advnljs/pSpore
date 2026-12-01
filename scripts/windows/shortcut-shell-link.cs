using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace PSpore.WindowsShortcut
{
    // Use the explicit Unicode Shell interface rather than an automation
    // property that can depend on the system code page.
    public static class ShellLink
    {
        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLinkComObject { }

        [ComImport, Guid("000214F9-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellLinkW
        {
            // Declaration order is the native IShellLinkW vtable order.
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int capacity, IntPtr findData, uint flags);
            void GetIDList(out IntPtr itemList);
            void SetIDList(IntPtr itemList);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder description, int capacity);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int capacity);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder arguments, int capacity);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
            void GetHotkey(out ushort hotkey);
            void SetHotkey(ushort hotkey);
            void GetShowCmd(out int showCommand);
            void SetShowCmd(int showCommand);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder icon, int capacity, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string icon, int index);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
            void Resolve(IntPtr window, uint flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
        }

        public static void Write(string file, string target, string workingDirectory, string icon, string description, string arguments)
        {
            var instance = new ShellLinkComObject();
            var step = "load IShellLinkW";
            try
            {
                var link = (IShellLinkW)instance;
                step = "set the target";
                link.SetPath(target);
                step = "set the working directory";
                link.SetWorkingDirectory(workingDirectory);
                step = "set the icon";
                link.SetIconLocation(icon, 0);
                step = "set the description";
                link.SetDescription(description);
                if (!String.IsNullOrEmpty(arguments))
                {
                    step = "set the launch arguments";
                    link.SetArguments(arguments);
                }
                step = "save the link";
                ((IPersistFile)instance).Save(file, true);
            }
            catch (Exception error)
            {
                throw new InvalidOperationException("Windows Shell could not " + step + ": " + error.Message, error);
            }
            finally
            {
                Marshal.FinalReleaseComObject(instance);
            }
        }

        public static string ReadDescription(string file)
        {
            var instance = new ShellLinkComObject();
            try
            {
                ((IPersistFile)instance).Load(file, 0);
                var description = new StringBuilder(1024);
                ((IShellLinkW)instance).GetDescription(description, description.Capacity);
                return description.ToString();
            }
            finally
            {
                Marshal.FinalReleaseComObject(instance);
            }
        }
    }
}
