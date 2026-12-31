using System;
using System.Collections.Generic;
using System.IO;
using System.Windows.Forms;
using _3S.CoDeSys.Core;
using Beckhoff.TwinCAT.Storage;
using Beckhoff.TwinCAT.TcVsCompatibility.Microsoft.VisualStudio.Shell.Interop;

namespace PlcEngineHost
{
    /// <summary>The thread the engine may call back on. Its library loader needs it.</summary>
    sealed class MainThread : ITcSynchronizationContext
    {
        readonly Control control = new Control();
        public MainThread() { control.CreateControl(); var handle = control.Handle; }
        public void InvokeInPrimaryThread(Delegate call, object[] args, bool async)
        {
            if (async) control.BeginInvoke(call, args);
            else if (control.InvokeRequired) control.Invoke(call, args);
            else call.DynamicInvoke(args);
        }
    }

    /// <summary>
    /// Answers for the engine's software protection. This host has no user database and no keys, so every
    /// question about a right is answered with "no" and protected content cannot be read. Never answer "yes"
    /// here: that would claim rights nobody checked (README.md, "The boundary").
    /// </summary>
    sealed class NoRights : IStorageSecurityInfo
    {
        public int Questions;
        bool No() { Questions++; return false; }
        Exception Refused() { Questions++; return new NotSupportedException("protected PLC content is not supported"); }

        public byte[] SiGenerateSignature(Guid type, byte[] data) { throw Refused(); }
        public byte[] SiGetEncryptionKey(Guid type, string id) { throw Refused(); }
        public bool SiVerifySignature(Guid type, string id, byte[] data, byte[] signature) { return No(); }
        public void SiGetWriteOptions(Guid type, string id, out bool encrypt, out bool sign) { encrypt = false; sign = false; }
        public bool SiLoadUnsignedFile(Guid type, string id) { return No(); }
        public bool SiViewEncryptedFile(Guid type, string id) { return No(); }
        public void SiGetObjectProtectionInfo(out List<Guid> ids, out List<string> names, out List<string> texts) { ids = new List<Guid>(); names = new List<string>(); texts = new List<string>(); }
        public bool SiIsViewAllowed(Guid id) { return No(); }
        public bool SiIsDeleteAllowed(Guid id) { return No(); }
        public bool SiIsModifyAllowed(Guid id) { return No(); }
        public bool SiIsAddRemoveChildAllowed(Guid id) { return No(); }
        public bool SiOpLevelCheckPossible() { return false; }
        public OPError SiGetObjectProtection(Guid id, out Guid protection, bool inherit) { protection = Guid.Empty; return OPError.TC_NOT_INITIALIZED; }
        public string SiGetEncryptionFormatVersion(EncryptionTarget target) { return ""; }
        public bool SiTcHasUserRight(Guid right) { return No(); }
    }

    /// <summary>
    /// The engine asks its Visual Studio compatibility layer for the project's node in the shell. There is no
    /// shell and no open project here, and this says so.
    /// </summary>
    sealed class NoShell : IVsHierarchyWrapper, IWrappedIVsHierarchy
    {
        const int NotImplemented = unchecked((int)0x80004001);
        public IWrappedIVsHierarchy Create(object hierarchy) { return this; }
        public bool IsValid { get { return false; } }
        public int GetProperty(uint item, int property, out object value) { value = null; return NotImplemented; }
        public object GetUnderlyingObject() { return null; }
    }

    sealed class ReadReport : IArchiveReadReporter
    {
        readonly string file;
        readonly Action<string> note;
        public ReadReport(string path, Action<string> note) { file = Path.GetFileName(path); this.note = note; }
        public void ReportError(string text) { note("reading " + file + ": " + text); }
        public void ReportError(Exception e) { ReportError(e.Message); }
        public void ReportWarning(string text) { note("reading " + file + " (warning): " + text); }
        public void ReportWarning(Exception e) { ReportWarning(e.Message); }
        public bool Aborting { get { return false; } }
    }
}
