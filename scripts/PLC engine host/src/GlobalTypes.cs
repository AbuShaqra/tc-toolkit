using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using _3S.CoDeSys.Core;
using _3S.CoDeSys.Core.Objects;
using _3S.CoDeSys.Core.Options;
using Beckhoff.TwinCAT.PlcControl.DTObject;
using Beckhoff.TwinCAT.Storage;

namespace PlcEngineHost
{
    /// <summary>What a PLC project gets from the TwinCAT project around it: types and compiler settings.</summary>
    static class GlobalTypes
    {
        const string CompilerSettings = "{8F99A816-E488-41E4-9FA3-846536012284}";

        /// <summary>
        /// Gives the engine TwinCAT's types. It puts them into temporary libraries that it references from the
        /// library manager in <paramref name="source"/>, so they are visible in the project and in every library.
        /// </summary>
        public static void Add(Guid device, Guid application, ITcProjectSource source, string version, string projectTypes)
        {
            var assembly = Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "typesystem.dll"));
            var types = assembly.GetType("TypeSystem").GetMethod("Create").Invoke(null, new object[] { version, projectTypes, new Action<string>(Program.Log) });
            // By reflection: the interop type in the signature is the engine's own copy of the one above.
            typeof(IDataTypeObjectManager).GetMethod("AddTypeSystem").Invoke(DTObject.Manager, new[] { device, types });
            DTObject.Manager.AddGlobalTypes(device, application, source);
        }

        /// <summary>
        /// The event classes (TC_EVENTS) of the TwinCAT project the PLC project belongs to, as a type file in
        /// <paramref name="work"/>; null when it has none. Only those: its other types also come from libraries. The
        /// TwinCAT project is the one in the nearest folder that has one; of several, the one that names the PLC project.
        /// </summary>
        public static string EventClasses(string plcproj, string work, Action<string> note)
        {
            for (var folder = new DirectoryInfo(Path.GetDirectoryName(plcproj)); folder != null; folder = folder.Parent)
            {
                var found = folder.GetFiles("*.tsproj").Concat(folder.GetFiles("*.tspproj")).Select(f => File.ReadAllText(f.FullName)).ToList();
                if (found.Count == 0) continue;
                var name = Path.GetFileNameWithoutExtension(plcproj);
                if (found.Count > 1) found = found.Where(t => t.IndexOf(name + ".plcproj", StringComparison.OrdinalIgnoreCase) >= 0 || t.IndexOf(name + ".xti", StringComparison.OrdinalIgnoreCase) >= 0).ToList();
                if (found.Count != 1) { note("event classes: cannot tell which TwinCAT project in " + folder.Name + " the PLC project belongs to"); return null; }
                var section = Regex.Match(found[0], @"<DataTypes>[\s\S]*?</DataTypes>").Value;
                var events = string.Concat(Regex.Matches(section, @"<DataType>[\s\S]*?</DataType>").Cast<Match>().Select(m => m.Value).Where(t => t.Contains("<EventId>")));
                if (events == "") return null;
                var path = Path.Combine(work, "event-classes.tmc");
                File.WriteAllText(path, "<?xml version=\"1.0\"?>\r\n<TcModuleClass>\r\n<DataTypes>" + events + "</DataTypes>\r\n</TcModuleClass>");
                return path;
            }
            return null;
        }

        /// <summary>
        /// The project's options (its switched-off warnings among them). XAE hides warning 5410 in a project that
        /// has no compiler settings; settings that name no warning hide nothing.
        /// </summary>
        public static void ApplyOptions(IVsProjectReader reader)
        {
            var root = SystemInstances.OptionStorage.GetRootKey(OptionRoot.Project);
            var own = reader.ReadProjectOptions();
            if (own != null) Copy(own, root);
            if (!root.HasSubKey(CompilerSettings)) root.CreateSubKey(CompilerSettings)["DisabledWarningIds"] = "5410";
        }

        static void Copy(IOptionKey from, IOptionKey to)
        {
            foreach (var name in from.ValueNames) to[name] = from[name];
            foreach (var name in from.SubKeyNames) Copy(from.OpenSubKey(name), to.CreateSubKey(name));
        }
    }
}
