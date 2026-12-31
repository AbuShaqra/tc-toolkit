using System;
using _3S.CoDeSys.Core;

namespace PlcEngineHost
{
    /// <summary>
    /// The engine's message boxes, as log lines. A question gets its own default answer. An error or a warning means
    /// something did not work, so it also goes to <c>report</c>.
    /// </summary>
    sealed class ConsoleMessages : IMessageService5, IMessageServiceWithKeys
    {
        readonly Action<string> report;
        public ConsoleMessages(Action<string> report) { this.report = report; }

        static void Say(string kind, string text) { Program.Log("engine " + kind + ": " + text); }
        static PromptResult Ask(string text, PromptResult answer) { Say("question", text + " -> " + answer); return answer; }
        static PromptResult Ask(string text, object[] items, PromptResult answer, out bool[] selection) { selection = new bool[items == null ? 0 : items.Length]; return Ask(text, answer); }
        static int Pick(string text, int answer) { Say("choice", text + " -> " + answer); return answer; }

        public void Error(string s) { Say("error", s); report(s); }
        public void Warning(string s) { Say("warning", s); report(s); }
        public void Information(string s) { Say("info", s); }
        public void Error(string s, string key, params object[] a) { Error(s); }
        public void Warning(string s, string key, params object[] a) { Warning(s); }
        public void Information(string s, string key, params object[] a) { Information(s); }
        public void ErrorWithDetails(string s, EventHandler h, EventArgs e) { Error(s); }
        public void WarningWithDetails(string s, EventHandler h, EventArgs e) { Warning(s); }
        public void InformationWithDetails(string s, EventHandler h, EventArgs e) { Information(s); }
        public void ErrorWithDetails(string s, EventHandler h, EventArgs e, string key, params object[] a) { Error(s); }
        public void WarningWithDetails(string s, EventHandler h, EventArgs e, string key, params object[] a) { Warning(s); }
        public void InformationWithDetails(string s, EventHandler h, EventArgs e, string key, params object[] a) { Information(s); }

        public PromptResult Prompt(string s, PromptChoice c, PromptResult d) { return Ask(s, d); }
        public PromptResult Prompt(string s, object[] i, PromptChoice c, PromptResult d, out bool[] sel) { return Ask(s, i, d, out sel); }
        public PromptResult Prompt(string s, PromptChoice c, PromptResult d, string t, string id) { return Ask(s, d); }
        public PromptResult Prompt(string s, PromptChoice c, PromptResult d, string key, params object[] a) { return Ask(s, d); }
        public PromptResult Prompt(string s, object[] i, PromptChoice c, PromptResult d, out bool[] sel, string key, params object[] a) { return Ask(s, i, d, out sel); }
        public PromptResult Prompt(string s, PromptChoice c, PromptResult d, string t, string id, string key, params object[] a) { return Ask(s, d); }
        public PromptResult PromptWithDetails(string s, PromptChoice c, PromptResult d, EventHandler h, EventArgs e) { return Ask(s, d); }
        public PromptResult PromptWithDetails(string s, object[] i, PromptChoice c, PromptResult d, out bool[] sel, EventHandler h, EventArgs e) { return Ask(s, i, d, out sel); }
        public PromptResult PromptWithDetails(string s, PromptChoice c, PromptResult d, string t, string id, EventHandler h, EventArgs e) { return Ask(s, d); }
        public PromptResult PromptWithDetails(string s, PromptChoice c, PromptResult d, EventHandler h, EventArgs e, string key, params object[] a) { return Ask(s, d); }
        public PromptResult PromptWithDetails(string s, object[] i, PromptChoice c, PromptResult d, out bool[] sel, EventHandler h, EventArgs e, string key, params object[] a) { return Ask(s, i, d, out sel); }
        public PromptResult PromptWithDetails(string s, PromptChoice c, PromptResult d, string t, string id, EventHandler h, EventArgs e, string key, params object[] a) { return Ask(s, d); }
        public int MultipleChoicePrompt(string s, string[] i, int d, bool cancel, string key, params object[] a) { return Pick(s, d); }
        public int MultipleChoicePromptWithDetails(string s, string[] i, int d, bool cancel, EventHandler h, EventArgs e, string key, params object[] a) { return Pick(s, d); }

        public void ResetStoredResult(string id) { }
        public bool SupportsMultipleChoicePrompt { get { return true; } }
    }
}
