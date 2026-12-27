# TC Toolkit

![TC Toolkit: Structured Text editing, building and online monitoring for Beckhoff TwinCAT 3 PLC projects, in VS Code](media/icon.png)

**TC Toolkit** is a VS Code extension for editing, navigating, checking and running **Beckhoff
TwinCAT 3 PLC projects** (`.TcPOU`, `.TcGVL`, `.TcDUT`, `.TcIO`). It hides the XML wrapper behind a
two-pane Structured Text (IEC 61131-3) editor and writes your edits back into the original CDATA, so
TwinCAT and version control see no spurious diffs. A built-in language server, the project and library
explorers and the offline build run without TwinCAT; building and activating through XAE and online
monitoring use the TwinCAT installation on your PC.

> TC Toolkit is not affiliated with or endorsed by Beckhoff Automation. TwinCAT is a registered
> trademark of Beckhoff Automation GmbH.

**Website and online docs: [tctoolkit.dev](https://tctoolkit.dev).** The **[user guide](docs/user-guide.md)** explains every feature in detail (in VS Code: *Getting
started* in the TC Toolkit sidebar or on the start page). What changed in each release is in the
**[CHANGELOG](CHANGELOG.md)**.

## Install

You need no TwinCAT to edit, check and test a project.

### Install and make a first edit

1. **Install the extension.** In VS Code's **Extensions** view, search for **TC Toolkit** and click **Install**. It is on the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=a-abushaqra.twincat-plc-toolkit). Or run:

   ```sh
   code --install-extension a-abushaqra.twincat-plc-toolkit
   ```

2. **Open your project.** Use *File → Open Folder* and choose the folder with your TwinCAT solution or PLC project. The **TC
   Toolkit** icon in the Activity Bar shows its objects and libraries. No project at hand?
   [Create one](docs/user-guide.md#create-a-new-twincat-project).

3. **Open a `.TcPOU`** from **PLC Objects**. You see the declaration on top and the implementation below.

4. **Edit it.** With **Auto Sync** on (the default), every edit is written to the file as you type. To save with Ctrl+S instead,
   turn it off in the editor's **Actions** menu.

> **It opens as raw XML?** Right-click the tab → **Reopen Editor With… → TC Toolkit**.

### What each feature needs

| To do this | TwinCAT on this PC? | What you need |
|---|---|---|
| **Edit, navigate, complete, live checks** | No | VS Code 1.67 or newer |
| **Create a project, generate ST** | No | VS Code 1.67 or newer |
| **Check with *Build Project*** | No | Node.js 22 or newer. VS Code's own runtime is enough when it is Node.js 22+ |
| **Run unit tests** | No | Node.js 22 or newer, and **g++ 7 or later** |
| **Review changes as ST** | No | A project in a Git repository |
| **Work with an AI agent** | No | An MCP client, or VS Code 1.101 or newer for its own agent mode |
| **Update Library Definitions** | Only if a library your project references is not installed as a `.library` archive | Then: Windows, Windows PowerShell and TwinCAT XAE. Without XAE the command changes nothing, also not for the other libraries |
| **Build and activate through XAE** | Yes: XAE | Windows |
| **Monitor online, as XAE does** | Yes: XAE or XAR | A running PLC, on this PC or reached over a route set up in XAE |
| **Monitor online in direct mode** | No | A running PLC with a static route to this PC, and the [direct mode settings](docs/user-guide.md#connection-modes) |

- **Node.js** is found by itself. Otherwise install it, or set `tcToolkit.compiler.nodePath`.
- **g++** on Windows comes with MinGW-w64: see [what unit tests need](docs/user-guide.md#what-unit-tests-need).
- Optional: g++ also for *Build with g++*, and Microsoft's **C/C++** extension for IntelliSense on the generated C++.

### Install without the Marketplace

For an offline PC, or a version before 0.11.1:

1. Download `twincat-plc-toolkit-<version>.vsix` from the
   [GitHub Releases](https://github.com/AbuShaqra/tc-toolkit/releases).
2. In the **Extensions** view, open the **⋯** menu and choose **Install from VSIX…**. Or run:

   ```sh
   code --install-extension twincat-plc-toolkit-<version>.vsix --force
   ```

3. If it replaced an older version, **fully restart VS Code**.

## Features

![The PLC editor online: the path and type tag, PLC and connection status, the Build button and the Actions menu](media/readme/editor.png)

Each heading links to its section of the user guide.

- **[Two-pane editor](docs/user-guide.md#two-pane-editor)** — Declaration above, Implementation
  below, no raw XML. The header shows where the object lives and its status; **Build** and the
  **Actions ▾** menu (Generate ST, Build options, Start/Stop PLC, Auto Sync) sit on the right.
- **[Sidebar and start page](docs/user-guide.md#tc-toolkit-sidebar-and-start-page)** — the TC Toolkit
  Activity Bar container with **Start**, **PLC Objects** and **PLC Libraries**, and a start page with
  recent projects, project actions and settings. **[Create a new
  project](docs/user-guide.md#create-a-new-twincat-project)** (TwinCAT 3.1.4024 or 3.1.4026) without
  opening XAE.
- **[PLC Objects explorer](docs/user-guide.md#plc-objects-explorer)** — the solution → PLC project →
  object tree; create, delete, drag & drop, copy/paste, insert at cursor, and reference-aware rename
  (including visualizations, text lists and tasks), with the `.plcproj` kept in sync.
- **[PLC Libraries explorer](docs/user-guide.md#plc-libraries-explorer)** — every referenced library
  by its ST namespace, its types, members and methods, with *Insert Definition at Cursor*.
  **[Add](docs/user-guide.md#add-a-library-reference)**, change the version of or remove a library
  reference, and **[install a library](docs/user-guide.md#install-a-library)** with `tcpkg`.
  **[Update Library Definitions](docs/user-guide.md#update-library-definitions)** exports library
  signatures from installed `.library` archives, or from XAE for compiled libraries.
- **[Structured Text language support](docs/user-guide.md#structured-text-language-support)** —
  context-aware completion, conservative diagnostics, Go to Definition, Find References (the **PLC
  References** panel), pragma support and hover, structural folding.
- **[Generate ST](docs/user-guide.md#generate-st)** — export each PLC project to plain `.st` files
  under `ST_Files/`.
- **[Build Project](docs/user-guide.md#build-project)** — checks a PLC project offline with the
  bundled IEC 61131-3 compiler; problems appear in the Problems panel and the panes. Optionally writes
  the project as **[C++](docs/user-guide.md#c-output-optional)** and compiles it with g++.
- **[Build and Activate through XAE](docs/user-guide.md#build-and-activate-through-xae)** (Windows +
  TwinCAT XAE) — builds with XAE's own compiler, headless by default, and activates on a runtime of
  this PC you pick and confirm; the PLC program is installed as an autostart boot project.
- **[Unit tests](docs/user-guide.md#unit-tests)** — tests written in Structured Text in sidecar
  `*.test.st` files, run on your PC from the Test Explorer with the bundled compiler and g++.
- **[Library stubs](docs/user-guide.md#library-stubs)** — a free pack of declarations for each of more than
  150 TwinCAT libraries. Code that calls them compiles in a unit test without TwinCAT, the editor knows
  their blocks on a machine without the library's data, and an AI agent looks up their real inputs and
  outputs through the [MCP library tools](docs/user-guide.md#library-tools).
- **[Compare as ST](docs/user-guide.md#compare-twincat-xml-as-st)** — Git diffs of an object's
  Structured Text with the XML metadata stripped: from the editor, in Source Control, and optionally in
  plain `git diff`.
- **[Online monitoring](docs/user-guide.md#online-monitoring-live-values-write-plc-watch)** — live
  values next to the code over ADS, the **PLC Watch** view, confirmed one-off writes (off by default)
  and **Start / Stop PLC**.
- **[TwinCAT 3.1.4026 user-mode runtime](docs/user-guide.md#twincat-314026-user-mode-runtime)** —
  when its router refuses the connection, Go Online switches to TwinCAT's own ADS DLL by itself, and
  *Local runtime* finds the runtime's AMS Net ID.
- **[For AI coding assistants](docs/user-guide.md#for-ai-coding-assistants)** — a portable
  `CLAUDE.md` field guide to the TwinCAT file formats and a headless build harness, in `templates/`.
- **[AI agents (MCP server)](docs/user-guide.md#ai-agents-mcp-server)** — let a coding agent read,
  check and change PLC objects through TC Toolkit's own engine (see below).

![The Start Page: create or open a project and run project actions](media/readme/start-page.png)

## Use it with an AI agent

TC Toolkit includes an MCP server, so a coding agent — in an MCP client, or in VS Code's own agent mode —
can work on a TwinCAT PLC project **through TC Toolkit's own engine** instead of hand-editing the XML: read
and replace declarations and implementations, create and delete objects, members and folders with the
`.plcproj` kept in step, run the language checks and the bundled compiler's check, find out whether the project's
C++ can be generated and where that stops, write unit tests, see
its changes as ST diffs, look up the real blocks of vendor libraries in the [library stubs](docs/user-guide.md#library-stubs)
instead of guessing them, add or remove library references, and — only if you
allow it — run the tests and build through XAE.

Click **Connect AI Agent…** (the sparkle button in the PLC Objects title bar, or the Start Page's AI agents
card; also **TC Toolkit: Connect AI Agent…** in the Command Palette), pick your clients and restart them; VS Code's agent mode needs no
setup. An agent does not write a file you have unsaved edits in (except in a [remote window](docs/user-guide.md#remote-windows) with the
server on your own PC), its deletes are permanent (use version
control), it cannot rename, and XAE builds and test runs by an agent stay off unless you turn on
`tcToolkit.mcp.allowXaeBuild` or `tcToolkit.mcp.allowTestRun` in your user settings. Details, safety and troubleshooting:
**[user guide, AI agents](docs/user-guide.md#ai-agents-mcp-server)**.

## Settings

All settings are under `tcToolkit.*` (open them with *Settings* in the sidebar or on the start page).
Values set under the old `twincat.*` names (versions up to 0.10.1) are moved over automatically.

| Group | Settings |
|-------|----------|
| Diagnostics | `tcToolkit.diagnostics.*` — turn each type check on or off |
| Build Project | `tcToolkit.compiler.*` — C++ output, g++ build and path, Node.js path, another compiler build |
| XAE | `tcToolkit.xaeShell.*`, `tcToolkit.xaeBuild.*`, `tcToolkit.libraryDefinitions.shell` |
| Online monitoring | `tcToolkit.online.*`, `tcToolkit.adsDll.*` |
| Start page | `tcToolkit.startPage.recentProjectsShown` |
| Unit tests | `tcToolkit.tests.*` — Test Explorer on/off, run timeout, g++ path, library stub packs |
| Libraries | `tcToolkit.libraries.*` — installed-library folders, `tcpkg` path and arguments |
| Git | `tcToolkit.git.stDiff` — ST in plain `git diff` (manual/on/off); `tcToolkit.git.stDiffInSourceControl` — ST diffs in Source Control (on) |
| AI agents | `tcToolkit.mcp.allowXaeBuild` — let agents build through XAE (off; user settings only); `tcToolkit.mcp.confirmXaeBuild` — ask before each such build (on; user settings only); `tcToolkit.mcp.allowTestRun` — let agents run unit tests (off; user settings only) |

Every setting, its default and what it does: [user guide, Settings](docs/user-guide.md#settings).

## Known limitations

The full list is in the [user guide](docs/user-guide.md#known-limitations).

- Diagnostics are **conservative, not a compiler**: anything that cannot be fully resolved (including
  most things reached through a library type) is left unflagged. *Build Project* is the full check.
- Library ACTIONs are not completable.
- A library type is known once the project uses it, when the library is installed on this PC, from its stub
  pack, or after *Update Library Definitions*;
  `.compiled-library-v3` archives cannot be read ([details](docs/user-guide.md#how-library-symbols-are-resolved)).
- The inline references peek shows only the active component's panes; the **PLC References** panel
  shows everything.
- Through XAE: no remote targets, no single PLC project of a multi-project solution, no route writing.
  Online monitoring cannot force, and cannot see a code-only change that was built but not downloaded.

## Roadmap

What is planned next, in what order and when:
**[TC Toolkit Roadmap](https://claude.ai/artifact/8RG7TZtBV2cuupsrwWtknv)**.

## Contact

Questions, feedback and security reports: **[hello@tctoolkit.dev](mailto:hello@tctoolkit.dev)**. Bugs and feature requests are
welcome as [GitHub issues](https://github.com/AbuShaqra/tc-toolkit/issues); report a security problem by email
instead (see [SECURITY.md](SECURITY.md)).

## License

Copyright © 2026 A. AbuShaqra.

From version 0.11.0, this extension's original code is licensed under the
**[GNU Affero General Public License v3.0 or later](LICENSE)** (`AGPL-3.0-or-later`):
you may use, study, change and share it, and anyone who distributes a modified
version, or offers one to users over a network, must make its full source available
under the same licence. Versions up to and including 0.10.1 were released under the
MIT licence, and copies of those versions keep it.

Bundled third-party components (the Monaco Editor, the codicon font, the
TypeScript language services, the bundled compiler, and the runtime npm dependencies)
remain under their own licenses. Monaco's MIT license is at
[`media/monaco-editor/LICENSE.txt`](media/monaco-editor/LICENSE.txt); the full
inventory is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Disclaimer

This is an independent, community-built project. It is **not affiliated with,
endorsed by, or sponsored by Beckhoff Automation GmbH & Co. KG.** TwinCAT is a
registered trademark of Beckhoff Automation GmbH, and "Beckhoff" is a trademark of
Beckhoff Automation; both are used here only to describe compatibility. That is why
the extension is called **TC Toolkit** and its views **PLC Objects**, **PLC
Libraries** and **PLC References** rather than carrying the TwinCAT name. All other
trademarks are the property of their respective owners.
