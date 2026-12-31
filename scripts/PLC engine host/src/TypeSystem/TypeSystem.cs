using System;
using System.IO;
using TCatSysManagerLib;

/// <summary>
/// TwinCAT's built-in types, from Beckhoff's stand-alone system manager (the registered TcSysManagerRM). It is
/// used for its type system only: it opens no project, builds nothing and contacts no target. A library of its
/// own, because the engine's assemblies declare parts of the same interop types.
/// </summary>
public static class TypeSystem
{
    // Kept for the life of the process: the engine reads the type system through them.
    static object remoteManager, systemManager;

    public static object Create(string version, string projectTypes, Action<string> log)
    {
        remoteManager = Activator.CreateInstance(Type.GetTypeFromProgID("TcSysManagerRM", true));
        systemManager = ((ITcSysManagerRM)remoteManager).CreateSysManager15(version);
        object types = ((ITcSysManager4)systemManager).GetTypeSystem();
        if (projectTypes != null)
        {
            string message;
            int count = ((ITcTypeSystem2)types).ImportDataTypesFromTmcFile(projectTypes, out message);
            log("project event types: " + count + (string.IsNullOrEmpty(message) ? "" : " (" + message + ")"));
        }
        log("type system: " + ((ITcTypeSystem)types).TypeCount + " types");
        return types;
    }
}
