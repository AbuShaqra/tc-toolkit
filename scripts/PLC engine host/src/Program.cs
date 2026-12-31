using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace PlcEngineHost
{
    /// <summary>What to check and where to write the result (see README.md).</summary>
    sealed class Options
    {
        public string Project, Result, Work, DefinesFile, Engine, Configuration = "Debug", Platform = "TwinCAT RT (x64)";
        public bool UsedOnly;

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string value() { if (++i >= args.Length) throw new ArgumentException(args[i - 1] + " needs a value"); return args[i]; }
                switch (args[i])
                {
                    case "--project": o.Project = Path.GetFullPath(value()); break;
                    case "--result": o.Result = Path.GetFullPath(value()); break;
                    case "--work": o.Work = Path.GetFullPath(value()); break;
                    case "--defines": o.DefinesFile = Path.GetFullPath(value()); break;
                    case "--engine": o.Engine = Path.GetFullPath(value()); break;
                    case "--configuration": o.Configuration = value(); break;
                    case "--platform": o.Platform = value(); break;
                    case "--used": o.UsedOnly = true; break;
                    default: throw new ArgumentException("unknown argument " + args[i]);
                }
            }
            if (o.Project == null || o.Result == null || o.Work == null) throw new ArgumentException("--project, --result and --work are required");
            if (!File.Exists(o.Project)) throw new ArgumentException("no such project file: " + o.Project);
            return o;
        }
    }

    static class ExitCode
    {
        public const int Clean = 0, Errors = 1, Incomplete = 2, Failed = 3, Protected = 4;
    }

    static class Program
    {
        static readonly Dictionary<string, List<string>> Assemblies = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        static readonly Stopwatch Clock = Stopwatch.StartNew();

        public static double Seconds { get { return Clock.Elapsed.TotalSeconds; } }
        public static void Log(string text) { Console.WriteLine("[{0,6:F1}] {1}", Seconds, text); }

        [STAThread]
        static int Main(string[] args)
        {
            // The engine reports broken assumptions with Debug.Assert; without this each one is a modal dialog.
            Trace.Listeners.Clear();
            Trace.Listeners.Add(new LoggedAsserts());
            int code;
            try
            {
                var options = Options.Parse(args);
                var install = EngineInstall.Find(options.Engine);
                Log("engine " + install.Version + " in " + install.Root);
                Index(Path.Combine(install.Root, "Common"));
                Index(Path.Combine(install.Root, @"..\LacBinaries"));
                AppDomain.CurrentDomain.AssemblyResolve += Resolve;
                code = Run(options, install);
            }
            catch (ArgumentException e) { Log("ERROR " + e.Message); code = ExitCode.Failed; }
            catch (Exception e) { Log("ERROR " + e); code = ExitCode.Failed; }
            Console.Out.Flush();
            // Finalizers of the engine's COM wrappers can fail during a normal exit; every result is written by now.
            TerminateProcess(Process.GetCurrentProcess().Handle, code);
            return code;
        }

        // Not inlined: the engine's assemblies resolve only after Main has added the resolver.
        [MethodImpl(MethodImplOptions.NoInlining)]
        static int Run(Options options, EngineInstall install) { return new ProjectCheck(options, install).Run(); }

        static void Index(string folder)
        {
            foreach (var file in Directory.EnumerateFiles(folder, "*.dll", SearchOption.AllDirectories))
            {
                var name = Path.GetFileNameWithoutExtension(file);
                if (!Assemblies.TryGetValue(name, out var files)) Assemblies[name] = files = new List<string>();
                files.Add(file);
            }
        }

        static Assembly Resolve(object sender, ResolveEventArgs e)
        {
            var wanted = new AssemblyName(e.Name);
            if (wanted.Name.EndsWith(".resources", StringComparison.Ordinal) || !Assemblies.TryGetValue(wanted.Name, out var files)) return null;
            return Assembly.LoadFrom(files.FirstOrDefault(f => HasVersion(f, wanted.Version)) ?? files[0]);
        }

        static bool HasVersion(string file, Version version)
        {
            try { return AssemblyName.GetAssemblyName(file).Version == version; }
            catch (BadImageFormatException) { return false; }
        }

        [DllImport("kernel32.dll")]
        static extern bool TerminateProcess(IntPtr process, int exitCode);
    }

    /// <summary>The PLC engine of an installed TwinCAT 3.1.4026 build.</summary>
    sealed class EngineInstall
    {
        public string Root, Version;

        public static EngineInstall Find(string given)
        {
            if (given == null)
            {
                var twincat = Environment.GetEnvironmentVariable("TWINCAT3DIR");
                if (string.IsNullOrEmpty(twincat)) throw new ArgumentException("TwinCAT XAE is not installed (TWINCAT3DIR is not set)");
                var plc = Path.Combine(twincat, @"Components\Plc");
                if (Directory.Exists(plc)) given = Directory.GetDirectories(plc, "Build_4026.*").OrderByDescending(d => BuildNumber(d)).FirstOrDefault();
                if (given == null) throw new ArgumentException("no TwinCAT 3.1.4026 PLC engine under " + plc);
            }
            return new EngineInstall { Root = given.TrimEnd('\\', '/'), Version = Path.GetFileName(given.TrimEnd('\\', '/')).Replace("Build_", "") };
        }

        static Version BuildNumber(string folder)
        {
            return System.Version.TryParse(Path.GetFileName(folder).Substring("Build_".Length), out var v) ? v : new Version(0, 0);
        }
    }

    sealed class LoggedAsserts : TraceListener
    {
        int left = 15;
        public override void Write(string text) { }
        public override void WriteLine(string text) { }
        public override void Fail(string text) { Fail(text, null); }
        public override void Fail(string text, string detail) { if (left-- > 0) Program.Log("engine assertion: " + text + " " + detail); }
    }
}
