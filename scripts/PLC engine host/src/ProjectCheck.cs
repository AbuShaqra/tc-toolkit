using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using _3S.CoDeSys.Core;
using _3S.CoDeSys.Core.Components;
using _3S.CoDeSys.Core.LanguageModel;
using _3S.CoDeSys.Core.Messages;
using _3S.CoDeSys.Core.Objects;
using _3S.CoDeSys.DeviceObject;
using _3S.CoDeSys.LibManObject;
using Beckhoff.TwinCAT.Storage;
using Beckhoff.TwinCAT.TcVsCompatibility;
using MsBuildProject = Microsoft.Build.Evaluation.Project;

namespace PlcEngineHost
{
    /// <summary>Loads one .plcproj into the engine, checks it and writes the messages.</summary>
    sealed class ProjectCheck
    {
        // Type ids of engine components, as its plug-in list gives them.
        static readonly Guid DeviceFactory = new Guid("84d12aa5-3225-473b-9df6-18af40889bdf");
        static readonly Guid ApplicationFactory = new Guid("ecadc42e-716e-4ff3-a93c-0cd143f9743f");
        static readonly Guid LibraryManagerFactory = new Guid("0d8ede18-d6b2-4ca1-b541-41d7623886a8");
        static readonly Guid FileHandling = new Guid("59cb6b2b-42cc-4e9e-a588-a386c322393d");
        static readonly Guid ProjectSource = new Guid("8df45558-d6be-4694-9a6b-952c1edf4968");
        static readonly Guid BuildProperty = new Guid("24568a24-c491-472c-a21f-ee5d33859fab");
        const string DeviceType = "4096", DeviceX64 = "1002 0004";

        readonly Options options;
        readonly EngineInstall install;
        readonly NoRights rights = new NoRights();
        readonly List<string> notes = new List<string>();   // what could not be loaded: the result is incomplete
        readonly List<string> skipped = new List<string>(); // left out on purpose
        readonly HashSet<Guid> generated = new HashSet<Guid>();
        ComponentManager components;
        IObjectManager objects;
        ILibManObject7 libraries;
        readonly List<ILibManItem> references = new List<ILibManItem>(); // the project's own, without what the engine adds
        int project, listLibrary = -1;

        public ProjectCheck(Options options, EngineInstall install) { this.options = options; this.install = install; }

        public int Run()
        {
            Directory.CreateDirectory(options.Work);
            // Read first: a protected project is refused before the engine sees it.
            var properties = new Dictionary<string, string> { { "Configuration", options.Configuration }, { "Platform", options.Platform } };
            var file = new MsBuildProject(options.Project, properties, null);
            if (string.Equals(file.GetPropertyValue("Encrypted"), "true", StringComparison.OrdinalIgnoreCase))
            {
                Program.Log("REFUSED the project is protected (encrypted)");
                return ExitCode.Protected;
            }
            StartEngine();
            var application = LoadProject(file);
            WaitForLibraries();
            CheckLibraries();
            Compile(application);
            return Report();
        }

        void StartEngine()
        {
            WindowsFormsSynchronizationContext.AutoInstall = false;
            SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
            ComponentManager.SetRootFolder(install.Root);
            components = ComponentManager.Singleton ?? new ComponentManager();
            bool rebuilt;
            components.InitializePlugInCache((name, index, count) => { }, out rebuilt);
            var profile = "TwinCAT PLC Control_Build_" + install.Version;
            components.SetActiveProfile(profile, Profile.FromFile(Path.Combine(components.ProfilesFolder, profile + ".profile.xml")));
            components.CreateSystemInstances((name, type, index, count) => { });
            var engine = SystemInstances.Engine;
            ((IEngine2)engine).SetMessageService(new ConsoleMessages(EngineMessage));
            ((ITcEngine)engine).SynchronizationContext = new MainThread();
            engine.Initialize();
            engine.ReportUIReady();
            TcWrapperFactory.GetInstance.AddWrapper(new NoShell());
            objects = SystemInstances.ObjectMgr;
            Program.Log("engine started" + (rebuilt ? " (plug-in cache built)" : ""));
        }

        /// <summary>
        /// An error or warning box of the engine means the check may be incomplete. One is expected in every run:
        /// TwinCAT's PLC object cannot add its own declarations without the open project (README.md, "The boundary").
        /// </summary>
        void EngineMessage(string text)
        {
            if (text.IndexOf("'PLC' is providing language model information", StringComparison.Ordinal) < 0) notes.Add("engine: " + text);
        }

        T New<T>(Guid type) where T : class { return components.CreateInstance<T>(type); }

        Guid LoadProject(MsBuildProject file)
        {
            var name = Path.Combine(options.Work, "check.project");
            project = SystemInstances.Engine.Projects.CreateProject(name, "check", new[] { ProjectAttributes.Primary, ProjectAttributes.ProvidesLanguageModel }).Handle;
            var device = AddDevice();
            var plc = objects.GetAllObjects(project).First(id => TypeName(id) == "PlcLogicObject");

            var files = New<IFileHandling>(FileHandling);
            Version version;
            var reader = files.ProjectArchive.CreateVSProjectReader(file, out version);
            var application = new Guid(file.GetPropertyValue("Application"));
            var applicationName = file.GetPropertyValue("Name");
            var applicationObject = objects.ObjectFactoryManager.GetFactory(ApplicationFactory).Create();
            libraries = ReadLibraries(file, reader);

            GlobalTypes.ApplyOptions(reader);
            var source = New<ITcProjectSource>(ProjectSource);
            source.AddObject(Guid.Empty, application, applicationObject, applicationName, new IObjectProperty[0]);
            source.AddObject(application, new Guid(file.GetPropertyValue("LibraryReferences")), libraries, "References", new IObjectProperty[0]);
            GlobalTypes.Add(device, application, source, install.Version, GlobalTypes.EventClasses(options.Project, options.Work, notes.Add));

            AddApplication(plc, application, applicationObject, applicationName);
            SetDefines(application);
            foreach (var node in source[application].ChildNodes.ToList()) AddNode(application, node, null);

            var suppress = (IEngine5)SystemInstances.Engine;
            suppress.BeginSuppressUpdateLanguageModel(); // one update at the end instead of one per object
            try
            {
                var tasks = new List<TaskFile>();
                var items = file.Items.Where(i => i.ItemType == "Compile").ToList();
                if (items.Count == 0) notes.Add("the project lists no object for " + options.Configuration + "|" + options.Platform);
                foreach (var item in items) AddFile(files, reader, item, application, tasks);
                AddGenerated(files, application, tasks);
            }
            finally { suppress.EndSuppressUpdateLanguageModel(); }
            Program.Log("project loaded: " + objects.GetObjectCount(project) + " objects");
            return application;
        }

        string TypeName(Guid id) { return objects.GetMetaObjectStub(project, id).ObjectType.Name; }

        Guid AddDevice()
        {
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"Beckhoff\TwinCAT\PlcEngineering\Devices", DeviceType, DeviceX64);
            var newest = Directory.GetDirectories(folder).Select(Path.GetFileName).OrderByDescending(v => Version.TryParse(v, out var n) ? n : new Version(0, 0)).First();
            var factory = objects.ObjectFactoryManager.GetFactory(DeviceFactory);
            var id = objects.AddObject(project, Guid.Empty, Guid.NewGuid(), factory.Create(new[] { DeviceType, DeviceX64, newest }), "Device", -1);
            factory.ObjectCreated(project, id); // adds the PLC below it
            return id;
        }

        ILibManObject7 ReadLibraries(MsBuildProject file, IVsProjectReader reader)
        {
            var manager = (ILibManObject7)objects.ObjectFactoryManager.GetFactory(LibraryManagerFactory).Create();
            Try("library versions", () => reader.LoadPlaceholderResolution(file, ((ILibManObject5)manager).PlaceholderRedirection));
            long id = 1;
            foreach (var item in file.Items.Where(i => i.ItemType == "PlaceholderReference" || i.ItemType == "LibraryReference"))
                Try("library " + item.EvaluatedInclude, () =>
                {
                    var reference = reader.ReadLibManItem(item, manager, id++);
                    manager.Add(reference);
                    references.Add(reference);
                });
            return manager;
        }

        /// <summary>
        /// The engine compiles without a library that is not installed and says nothing, so ask for each one. A version
        /// the project pins (PlaceholderResolution) replaces the reference's default.
        /// </summary>
        void CheckLibraries()
        {
            var pinned = ((ILibManObject5)libraries).PlaceholderRedirection;
            foreach (var reference in references)
            {
                var item = reference;
                var placeholder = reference as IPlaceholderLibManItem;
                var version = placeholder == null ? null : pinned.GetRedirectedPlaceholderResolution(placeholder.PlaceholderName);
                Try("library " + reference.Name + (string.IsNullOrEmpty(version) ? "" : ", pinned to " + version), () =>
                {
                    if (!string.IsNullOrEmpty(version)) item = ((ILibManObject2)libraries).CreateManagedLibManItem(version, 0);
                    var failure = ((ILibManItem2)item).TryLoad();
                    if (failure != null) throw failure;
                });
            }
        }

        void Try(string what, Action action)
        {
            try { action(); }
            catch (Exception e) { notes.Add(what + ": " + e.Message); }
        }

        /// <summary>
        /// The application is in the tree when TwinCAT's PLC object looks up the open TwinCAT project for it, finds
        /// none and throws. The object is there; only that object's own additions are missing (README.md, "The boundary").
        /// </summary>
        void AddApplication(Guid plc, Guid id, IObject application, string name)
        {
            try { objects.AddObject(project, plc, id, application, name, -1); }
            catch (NullReferenceException e) when (objects.ExistsObject(project, id) && e.StackTrace.Contains("GetProjectNode"))
            {
                Program.Log("no open TwinCAT project, as expected");
            }
        }

        void SetDefines(Guid application)
        {
            var defines = options.DefinesFile == null ? "" : File.ReadAllText(options.DefinesFile).Trim();
            if (defines == "") return;
            var property = New<IBuildProperty>(BuildProperty);
            property.CompilerDefines = defines;
            SetProperties(application, new IObjectProperty[] { property });
        }

        void SetProperties(Guid id, IObjectProperty[] properties)
        {
            if (properties == null || properties.Length == 0) return;
            var meta = objects.GetObjectToModify(project, id);
            bool ok = false;
            try { foreach (var property in properties.Where(p => p != null)) meta.AddProperty(property); ok = true; }
            finally { objects.SetObject(meta, ok, null); }
        }

        void AddFile(IFileHandling files, IVsProjectReader reader, Microsoft.Build.Evaluation.ProjectItem item, Guid application, List<TaskFile> tasks)
        {
            var path = Path.Combine(item.Project.DirectoryPath, item.EvaluatedInclude);
            switch (Path.GetExtension(path).ToLowerInvariant())
            {
                case ".tctto":
                    Try("task " + item.EvaluatedInclude, () => tasks.Add(TaskFile.Read(path)));
                    return;
                case ".tcvis":
                case ".tcvmo": // the visualization compiler needs the open TwinCAT project
                    skipped.Add(item.EvaluatedInclude);
                    return;
            }
            Try(item.EvaluatedInclude, () => AddNode(application, Read(files, path), reader.ReadPropertiesFromProjectFile(item)));
        }

        ITcProjectSourceNode Read(IFileHandling files, string path)
        {
            Version version;
            var node = files.Read(path, new ReadReport(path, notes.Add), out version, rights);
            if (node.WasEncrypted) throw new NotSupportedException("the file is protected");
            return node;
        }

        void AddNode(Guid parent, ITcProjectSourceNode node, IObjectProperty[] properties)
        {
            // A folder inside a block only sorts its members; below a folder object they would not be members.
            if (node.ObjectType.Name == "FolderObject") { foreach (var child in node.ChildNodes) AddNode(parent, child, null); return; }
            var id = objects.AddObject(project, parent, node.ObjectGuid, node.GetObject(), node.Name, -1);
            SetProperties(id, properties);
            SetProperties(id, node.GetProperties());
            foreach (var child in node.ChildNodes) AddNode(id, child, null);
        }

        void AddGenerated(IFileHandling files, Guid application, List<TaskFile> tasks)
        {
            var folder = Path.Combine(options.Work, "generated");
            var programs = tasks.SelectMany(t => t.Programs).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            // The visualization task's program comes with the visualizations, which are left out. Any other call is
            // compiled as written, so the compiler reports one that is wrong.
            foreach (var program in programs.Where(p => p.StartsWith("VisuElems.", StringComparison.OrdinalIgnoreCase)).ToList()) { programs.Remove(program); skipped.Add("task call " + program); }
            if (options.UsedOnly && programs.Count == 0) notes.Add("no task calls a program, so there is no used code to check");

            var caller = Read(files, TaskFile.WriteCaller(folder, programs));
            AddNode(application, caller, null);
            generated.Add(caller.ObjectGuid);

            // Every library sees the engine's temporary library of global types, so the list goes there. In memory only.
            var list = Read(files, TaskFile.WriteList(folder, tasks));
            var types = SystemInstances.Engine.Projects.Projects.FirstOrDefault(p => p.Library && (p.Id ?? "").StartsWith("tc3_globaltypes_global", StringComparison.OrdinalIgnoreCase));
            if (types == null) { notes.Add("the library of global types is not loaded, so libraries do not see " + TaskFile.ListName); AddNode(application, list, null); }
            else { objects.AddObject(types.Handle, Guid.Empty, list.ObjectGuid, list.GetObject(), list.Name, -1); listLibrary = types.Handle; }
            generated.Add(list.ObjectGuid);
        }

        void WaitForLibraries()
        {
            var engine = SystemInstances.Engine;
            if (listLibrary >= 0) engine.UpdateLanguageModel(listLibrary);
            engine.UpdateLanguageModel(project);
            var model = (ILanguageModelManager9)SystemInstances.LanguageModelMgr;
            model.ProcessQueuedLibraryPreCompileContexts(true);
            var until = DateTime.UtcNow.AddSeconds(60);
            for (int quiet = 0; quiet < 20;)
            {
                if (DateTime.UtcNow > until) { notes.Add("the libraries did not finish loading"); return; }
                Application.DoEvents();
                Thread.Sleep(15);
                int left;
                quiet = objects.IsLoadProjectFinished(project, out left) && model.PendingLibrariesInLoadQueue == 0 ? quiet + 1 : 0;
            }
            Program.Log("libraries loaded");
        }

        void Compile(Guid application)
        {
            var model = SystemInstances.LanguageModelMgr;
            model.Compile(application);
            if (options.UsedOnly) return;
            var messages = SystemInstances.MessageStorage;
            foreach (var category in messages.Categories) messages.ClearMessages(category);
            ((ILanguageModelManager15)model).CheckAllApplicationObjects(application);
        }

        int Report()
        {
            var counts = new Dictionary<string, int>();
            bool finished = false;
            var text = new StringBuilder();
            var storage = SystemInstances.MessageStorage;
            foreach (var message in storage.Categories.SelectMany(c => storage.GetMessages(c)))
            {
                if (message.Text.StartsWith("Compile complete", StringComparison.Ordinal)) finished = true;
                var kind = Kind(message);
                var severity = message.Severity == Severity.FatalError ? Severity.Error : message.Severity;
                int count;
                counts.TryGetValue(kind + severity, out count);
                counts[kind + severity] = count + 1;
                var number = message is IMessage3 ? message.GetType().GetProperty("Number") : null;
                text.AppendLine(string.Join("\t", kind, severity, number == null ? "" : "" + number.GetValue(message, null), Where(message), message.Position >> 32, OneLine(message.Text)));
            }
            Func<string, int> of = key => counts.TryGetValue(key, out var n) ? n : 0;
            if (rights.Questions > 0) notes.Add("the engine asked " + rights.Questions + " question(s) about user rights and got no permission");
            if (of("LError") > 0) notes.Add(of("LError") + " error(s) in libraries, so the project may not be checked in full");
            foreach (var note in notes) text.AppendLine("N\tNotLoaded\t\t\t\t" + OneLine(note));
            foreach (var item in skipped) text.AppendLine("N\tSkipped\t\t\t\t" + OneLine(item));
            File.WriteAllText(options.Result, text.ToString(), new UTF8Encoding(false));

            Program.Log(string.Format("RESULT mode={0} finished={1} errors={2} warnings={3} libraryErrors={4} taskCallErrors={5} notLoaded={6} skipped={7} rightsAsked={8} seconds={9:F1}",
                options.UsedOnly ? "used" : "all", finished ? 1 : 0, of("PError"), of("PWarning"), of("LError"), of("GError"), notes.Count, skipped.Count, rights.Questions, Program.Seconds));
            if (of("PError") + of("GError") > 0) return ExitCode.Errors;
            return finished && notes.Count == 0 ? ExitCode.Clean : ExitCode.Incomplete;
        }

        /// <summary>P: the project's code. G: the generated task calls. L: a library, or a message without an object.</summary>
        string Kind(IMessage message)
        {
            if (generated.Contains(message.ObjectGuid)) return "G";
            return message.ProjectHandle == project && Where(message) != "" ? "P" : "L";
        }

        string Where(IMessage message)
        {
            try
            {
                var path = objects.GetObjectNamePath(message.ProjectHandle, message.ObjectGuid);
                return string.Join(".", message.ProjectHandle == project ? path.Skip(3) : path); // device, PLC, application
            }
            catch (Exception) { return ""; } // a message of the build itself has no object
        }

        static string OneLine(string text) { return text.Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' '); }
    }
}
