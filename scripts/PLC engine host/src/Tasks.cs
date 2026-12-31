using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace PlcEngineHost
{
    /// <summary>
    /// What a TwinCAT task gives the compiler, generated from its .TcTTO file: the task information list and the
    /// calls of its programs. The engine's own task object is not loaded, as it needs the open TwinCAT project.
    /// </summary>
    sealed class TaskFile
    {
        public const string ListName = "TwinCAT_SystemInfoVarList", CallerName = "HostTaskCalls";

        public string Name;
        public List<string> Programs;

        public static TaskFile Read(string path)
        {
            var task = XDocument.Load(path).Descendants().First(e => e.Name.LocalName == "Task");
            return new TaskFile
            {
                Name = (string)task.Attribute("Name"),
                Programs = task.Elements().Where(e => e.Name.LocalName == "PouCall")
                    .SelectMany(e => e.Elements().Where(n => n.Name.LocalName == "Name")).Select(n => n.Value.Trim()).Where(n => n != "").ToList()
            };
        }

        /// <summary>The list as TwinCAT declares it (names and types as in a built project's .tmc).</summary>
        public static string WriteList(string folder, IList<TaskFile> tasks)
        {
            var text = new StringBuilder("VAR_GLOBAL\r\n\t_AppInfo : PlcAppSystemInfo;\r\n");
            text.Append("\t_TaskInfo : ARRAY[1.." + Math.Max(1, tasks.Count) + "] OF PlcTaskSystemInfo;\r\n");
            foreach (var id in tasks.Select(t => Regex.Replace(t.Name, @"\W", "_")).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                text.Append("\t_TaskPouOid_" + id + " : OTCID;\r\n\t_TaskOid_" + id + " : OTCID;\r\n");
            }
            text.Append("END_VAR\r\n");
            return Write(folder, ListName + ".TcGVL", "GVL", ListName, "", text.ToString(), null);
        }

        /// <summary>A program that calls what the tasks call. `linkalways` makes it, and all it reaches, used code.</summary>
        public static string WriteCaller(string folder, IEnumerable<string> programs)
        {
            var body = string.Join("\r\n", programs.Select(p => p + "();"));
            return Write(folder, CallerName + ".TcPOU", "POU", CallerName, " SpecialFunc=\"None\"",
                "{attribute 'linkalways'}\r\nPROGRAM " + CallerName + "\r\nVAR\r\nEND_VAR\r\n", body == "" ? ";" : body);
        }

        static string Write(string folder, string file, string tag, string name, string attributes, string declaration, string body)
        {
            Directory.CreateDirectory(folder);
            var path = Path.Combine(folder, file);
            var implementation = body == null ? "" : "    <Implementation>\r\n      <ST><![CDATA[" + body + "]]></ST>\r\n    </Implementation>\r\n";
            File.WriteAllText(path, "<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<TcPlcObject Version=\"1.1.0.1\">\r\n  <" + tag + " Name=\"" + name + "\" Id=\"" + Guid.NewGuid().ToString("B") + "\"" + attributes + ">\r\n    <Declaration><![CDATA["
                + declaration + "]]></Declaration>\r\n" + implementation + "  </" + tag + ">\r\n</TcPlcObject>", new UTF8Encoding(true));
            return path;
        }
    }
}
