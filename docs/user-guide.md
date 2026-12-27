# TC Toolkit user guide

The detailed guide to every feature of TC Toolkit, the VS Code extension for Beckhoff TwinCAT 3 PLC
projects. To install it and make a first edit, see [Install](../README.md#install) in the README. What
changed in each release is in the [CHANGELOG](../CHANGELOG.md).

## Contents

**Start here**

- [Create a new TwinCAT project](#create-a-new-twincat-project)
- [TC Toolkit sidebar and start page](#tc-toolkit-sidebar-and-start-page)

**Edit**

- [Two-pane editor](#two-pane-editor)
- [Structured Text language support](#structured-text-language-support)
- [PLC Objects explorer](#plc-objects-explorer)
- [Generate ST](#generate-st)

**Libraries and stubs**

- [Library stubs](#library-stubs)
- [PLC Libraries explorer](#plc-libraries-explorer)
- [Add or install a library](#add-or-install-a-library)
- [Update Library Definitions](#update-library-definitions)

**Check, test and review**

- [Build project](#build-project)
- [Unit tests](#unit-tests)
- [Compare TwinCAT XML as ST](#compare-twincat-xml-as-st)
- [C++ output (optional)](#c-output-optional)

**Run on the PLC**

- [Build and activate through XAE](#build-and-activate-through-xae)
- [Online monitoring](#online-monitoring-live-values-write-plc-watch), with the
  [TwinCAT 3.1.4026 user-mode runtime](#twincat-314026-user-mode-runtime)

**AI agents**

- [AI agents (MCP server)](#ai-agents-mcp-server): connect one, remote windows, troubleshooting
- [What an agent can do](#what-an-agent-can-do), and what it cannot
- [Library tools](#library-tools): how an agent looks up library blocks
- [Agent safety](#agent-safety)
- [For AI coding assistants](#for-ai-coding-assistants)

**Reference**

- [Settings](#settings)
- [How library symbols are resolved](#how-library-symbols-are-resolved)
- [Known limitations](#known-limitations)

## Create a new TwinCAT project

*TC Toolkit: Create New Project…* writes a new, empty TwinCAT solution. You need no TwinCAT installation to
create one. You need TwinCAT XAE to build and run it.

### Create it

1. Run **Create New Project…** from the **Start** view, the start page or the Command Palette.
2. Choose TwinCAT 3.1.4024 or 3.1.4026, a name and a location. The name must be a valid identifier:
   letters, digits and underscores.
3. Choose whether to open the project in this window, in a new window, or to add it to the workspace.

### What you get

The solution is written to `<location>/<Name>/`, from a template that TwinCAT XAE itself produced:

- the solution and the system project are named `<Name>`, the PLC project `<Name>_PLC`;
- the PLC project contains `MAIN`, the `PlcTask` that calls it, and an empty global variable list
  `GVL_Main`.

Every project identity (GUID) is generated fresh, so two projects made this way never clash. The command
only creates a new solution: a folder that already holds a TwinCAT solution is refused.

## TC Toolkit sidebar and start page

TC Toolkit has its own icon in the Activity Bar. It opens the **TC Toolkit** sidebar with three views:

- **Start**: *Create New Project…*, *Open Existing Project…* and *Open Start Page*, plus links to this
  guide (*Getting started*), the roadmap, the release notes, the issue tracker and the settings.
- **PLC Objects**: the project's objects. See [PLC Objects explorer](#plc-objects-explorer).
- **PLC Libraries**: the project's libraries. See [PLC Libraries explorer](#plc-libraries-explorer).

PLC Objects and PLC Libraries used to live in VS Code's Explorer. You can still drag them back there.

### The start page

**Open Start Page** opens a full page in an editor tab. It works offline and follows your colour theme.

- **Create new project**: choose TwinCAT 3.1.4024 or 3.1.4026, a name and a location, then *Create*.
- **Open existing project**: a solution (`.sln`) or a folder, and the most recent TwinCAT solutions you
  opened or created here. Two are listed. When more are remembered (up to ten), a **Show all** tile
  expands the list. `tcToolkit.startPage.recentProjectsShown` changes how many are listed.
- **Project actions**: *Generate ST*, *Update Library Definitions* and *Build project*. On Windows, where
  XAE can run, also *Build through XAE*, *Build and Activate through XAE…* and *Show Activation Targets*.
  Last comes *Go Online…*, which becomes *Go Offline* while you are online.
- **Unit tests**: *Run all tests* (with the last run's counts), *Open Test Explorer* and *Refresh tests*.
  See [Unit tests](#unit-tests).
- **Git diffs as ST**: *Enable ST diffs in Git*, *Disable ST diffs in Git* and *Refresh ST changes*. The
  same choice is the `tcToolkit.git.stDiff` setting. See
  [Compare TwinCAT XML as ST](#compare-twincat-xml-as-st).
- **AI agents**: *Connect AI Agent…*. See [AI agents](#ai-agents-mcp-server).
- **Help and links**.
- **Settings**: where the XAE Shell and g++ were found, as described next.

Every action is also a Command Palette command under **TC Toolkit:**, for example *TC Toolkit: Create New
Project…*, *TC Toolkit: Open Start Page* and *TC Toolkit: Generate ST*.

### The Settings card

- **XAE Shell**: where the shell of each TwinCAT version was found, with *Change…* and *Detect again*. See
  [XAE Shell paths](#xae-shell-paths).
- **g++** (optional, used only by *Build with g++*): the path set in `tcToolkit.compiler.gppPath`. While
  that setting is empty, it shows the g++ a build would use, or *not found*. A set path that does not
  work, or a g++ older than 7, is marked with a warning. *Change…* opens the setting in your User
  settings; *Detect again* runs *Detect g++*.

## Two-pane editor

Opens `.TcPOU`, `.TcGVL`, `.TcDUT` and `.TcIO` files with the Declaration (variables) on top and the
Implementation below, separated by a resizable splitter. No raw XML.

![The two-pane editor on FB_Cylinder: the header with the object's path, type tag and member list, the Declaration pane on top and the Implementation below](images/two-pane-editor.png)

### Saving and Auto Sync

**Auto Sync** in the **Actions** menu decides when your edits reach the file:

- **On** (the default): every edit is written to the file as you type.
- **Off**: edits wait for Ctrl+S. The header then says *Manual Sync*, and *Unsaved Changes* while some
  wait.

### The header

The header is one slim row in your theme's colours. From left to right:

- **The TC Toolkit mark.** Hover it for the version.
- **Where the object lives**: the PLC project, the folders inside it and the object's name. Hover it for
  the full path.
- **A type tag**: POU, GVL, DUT, IO, …
- **The member list**: the object's methods, properties and actions.
- **Status items**: the PLC state (*PLC Run*, *PLC Stop*, …) and *Online* while online, *Building…* or
  *XAE build…* while a build runs, *Manual Sync* while Auto Sync is off, and the sync state (*Synced*,
  *Unsaved Changes*).
- **Build**, the hammer: one click checks the project with the bundled IEC 61131-3 compiler.
- **Actions ▾**: everything else.

In a narrow editor the status items shrink to coloured dots before the object's name is cut. Hover a dot
for its text. In a very narrow editor *Actions* folds to **⋯ ▾**.

### The Actions menu

- **Generate ST**, with *Choose projects…* when the workspace has several PLC projects.
- **Build** with its options: *Generate C++*, *Build with g++* and, on Windows, the XAE entries.
- **Start PLC** / **Stop PLC**, only while online.
- **Auto Sync**, on or off.

A disabled entry says why on its second line. The menu's foot shows the extension's version. The menu
works from the keyboard: Enter, Space or the arrow keys open it, the arrows, Home and End move, and Escape
closes it.

### The title-bar buttons

The editor tab's title bar has **Build through XAE**, **Build and Activate** and **Show Activation
Targets** (on Windows only), and **Go Online** / **Go Offline**, one button that follows the online state.

The same buttons sit in the **PLC Objects** view's title bar while the workspace has a PLC project, and as
tiles on the start page. So they are at hand with no file open.

### When a file changes on disk under your edits

This concerns edits that are not in the file yet (Auto Sync off) while another tool, a Git checkout or a
coding agent changes that file. Your edits are kept, never dropped or overwritten.

- **The change left the parts you edited alone**: your edits simply stay pending on the new file.
- **It touched them**: the status reads *Changed on Disk: Unsaved Changes Kept* and a notification offers
  three choices.
  - **Keep My Edits**: they stay pending on the new file. Saving writes them over the parts they touch.
  - **Compare**: the file on disk next to the file with your edits.
  - **Discard My Edits**.
- **The method, property or action you edited was renamed or deleted**: your edit has no place to go.
  *Compare* shows its text on its own, and it stays until you discard it.

Saving while the file is in this state asks first.

## Structured Text language support

Completion, live checks, navigation, pragmas and folding work in both panes, offline, with no TwinCAT.

![Completion after GVL_Hmi. lists the global list's members with their types](images/completion.png)

### Code completion

Completion offers only what is legal at the caret: `x : ▮` gets types and library namespaces (not
`END_IF`), `x := ▮` gets values, and a call's parentheses get its parameters first. It covers:

- **Your project**: local and method variables, POU members, GVL globals, DUT struct fields and enum
  members.
- **Member access** with a dot (`fb.member`), also through `REFERENCE TO` and `POINTER TO`.
- **Named parameters**, including `FB_init` arguments at a declaration, and struct fields inside a
  structured initializer.
- **The language**: standard types and keywords, the standard functions and function blocks (`TON`, `ADR`,
  `INT_TO_BYTE`, …), and snippets for common constructs (`IF`, `CASE`, `FOR`, …).
- **Referenced libraries**, behind their namespace (`Tc2_Standard.▮`) and without it (`FB_Iot` offers
  `FB_IotFunctions_Message`). Types come where a type belongs, functions and enums in code, below your own
  names.

Only the libraries in the project's `.plcproj` count. One this machine has no definitions for is completed
from its [stub pack](#library-stubs).

### Live checks

The checks are **conservative by design**: anything that cannot be fully resolved is never flagged, so you
do not get a wall of false errors. They catch:

- unbalanced blocks (`IF`/`END_IF`, `CASE`, `FOR`, `WHILE`, `REPEAT`);
- undeclared identifiers;
- access to a member a resolved type does not have (`fb.NoSuchField`);
- named call arguments that do not exist (`fb(badParam := …)`);
- clear assignment mismatches (`anInt := aStruct`).

They understand pragmas (`{attribute …}`, `{region}`), direct I/O addresses (`AT %I*`), typed and time
literals, `AND_THEN`, `REF=`, inheritance (`EXTENDS`, `IMPLEMENTS`), the standard library and your
referenced libraries. A type or function of a referenced library is not reported as undeclared, also when
only its stub pack describes it.

Each check can be turned off: see [Settings](#settings). For the full check of a project, use
[Build Project](#build-project).

### Go to Definition

Works across components and files. It jumps into the right file and pane and highlights the symbol,
including named parameters at call sites and in the initializers of function block instances. It stays in your
project: a library's block has no source to jump to.

### Find References

The **PLC References** panel always gets the complete result: every occurrence across files and
components, grouped by file and component. The occurrences in view also show in the editor's inline peek.

Named arguments resolve to the right owner, including `FB_init` inputs written where a function block is
declared (`inst : FB_T(p := v)`). Matching is case-insensitive, as ST itself is.

### Pragmas

Pragmas are highlighted for what they are, in all five categories TwinCAT documents: attributes, messages,
conditional compilation, regions and warning suppression.

- Typing `{` offers the pragma heads.
- `{attribute '▮'}` offers **78 attribute names**: the ones Beckhoff documents, plus the ones that only
  occur in the wild (`object_name`, `TcGenerated`, …).
- **Hovering a pragma** explains its category, shows its syntax and links its Beckhoff Infosys page where
  there is one.
- Unknown names are never flagged. TwinCAT supports user-defined attributes, and one you invented is
  highlighted exactly like a built-in one.

### Folding

Folding follows the structure of ST, not indentation, in both panes. `{region "…"}` … `{endregion}`
collapses, nested regions included. So do `VAR`…`END_VAR` and every other declaration section, `IF`,
`CASE`, `FOR`, `WHILE`, `REPEAT`, `STRUCT`, `UNION` and `TYPE`. A 200-line `VAR` block folds to its
heading.

Nothing folds where ST has no block: an attribute pragma or an oddly indented line never grows a fold
arrow of its own. A stray `{endregion}` is ignored rather than cutting a fold short.

## PLC Objects explorer

Browse POUs, interfaces, GVLs and DUTs with their methods, properties, actions and virtual folders. Create
and delete files, folders, methods, properties and actions. The nearest `.plcproj` is kept in sync
automatically.

![PLC Objects: the sample project's folders, with FB_Cylinder open to show its properties and methods](images/plc-objects.png)

### The tree

When the opened folder contains TwinCAT solutions, the explorer shows each solution first and its PLC
projects underneath:

```text
TcToolkitSample             Solution (.sln)
└─ TcToolkitSample_PLC      PLC project (.plcproj)
   ├─ GVLs
   ├─ POUs
   └─ DUTs
```

- A solution can contain any number of PLC projects, and a workspace several solutions.
- Solutions of the same name get the shortest parent-folder suffix that tells them apart. PLC project names
  are compared only within their own solution.
- A `.plcproj` that no solution references is shown as a top-level project. With no TwinCAT solution, the
  explorer shows projects and folders.
- Generated `.st` files and unit tests (`*.test.st`, see [Unit tests](#unit-tests)) are listed too. They
  open as Structured Text and take no TwinCAT command.

**Every kind has its own icon.** Function blocks, programs and functions look different. A DUT shows
whether it is a structure, an enumeration, a union or an alias. Methods, properties, property accessors,
actions and transitions have their own glyphs. Hover a row to see its kind spelled out.

**The tree follows you.** While the view is showing, switching editors reveals and highlights the matching
item. When you open the view later, it goes to the file you are in. Go to Definition and Find References
expand the tree and highlight the exact method, property, accessor, action or transition they opened.

**The title bar** has Build through XAE, Build and Activate, Go Online / Go Offline and Show Activation
Targets while the workspace has a PLC project. VS Code shows a view's title buttons when the pointer is
over the view or it has focus.

### Move with drag and drop

- **Members**: drag a method, property or action into one of its POU's virtual folders, or onto the file to
  move it back to the root. The edit is one `FolderPath` attribute on the member's tag, and folder tags are
  placed exactly where TwinCAT expects them, so XAE loads the result cleanly.
- **Files and folders**: drag them into other folders. The `.plcproj` is synced again automatically.

Drops that make no sense do nothing. A component never leaves its file, a folder cannot be dropped into its
own subtree, and a name that is taken at the destination is refused rather than overwritten.

### Duplicate with copy and paste

Right-click → **Copy** / **Paste**, or press **Ctrl+C** / **Ctrl+V** while the view is focused.

- **A member** can be pasted into **another** function block. Interface members go only into interfaces.
  Pasting onto a component puts the copy beside it, in the same virtual folder. If the name is taken, a
  prompt suggests `Name_Copy`.
- **A file** always asks for the new object's name. Everything that carries its identity is then
  rewritten: the root name, the declaration header, the `LineIds` and every internal Id GUID. So the
  duplicate never collides with its source in TwinCAT.

### Insert objects into your code

Right-click a POU, interface, GVL, DUT or one of its members:

- **Insert at Cursor** puts its bare name into the pane you were last editing.
- **Insert Definition at Cursor** (POUs and members) inserts a ready-to-fill call with the object's real
  parameter list:

```
fbGripper(
    bExecute := ,  // BOOL
    nId      := ,  // UDINT
    bDone    => ,  // BOOL
);
```

A function block is inserted under a derived **instance** name (`FB_Gripper` → `fbGripper`), because ST
calls an instance and never the type. Replace it with your own. Functions and programs are inserted under
their own name. A method or action is inserted bare, since the instance to call it on is whatever you
already have.

### Rename with references

Right-click → **Rename**, or press **F2** while the view is focused. You can rename files, methods,
properties, actions, transitions, disk folders and virtual folders. The XML identity (tag name, declaration
header, `LineIds`) and the `.plcproj` follow. Internal Ids are kept, so TwinCAT sees a rename, not a new
object.

If the symbol is referenced in code, a dialog offers **rename only**, or **rename and update every
reference** across the project. The update covers:

- call sites, instance declarations and qualified uses;
- symbol paths in visualizations (`.TcVIS`, `.TcVMO`);
- dynamic-text entries in text lists (`.TcTLO`, `.TcGTLO`);
- the POU a task calls (`.TcTTO`).

Updates are conservative:

- A path is rewritten only when it provably resolves to the renamed symbol through the project's types.
- A task's POU call is rewritten only when it names that exact object, never a library POU such as
  `VisuElems.Visu_Prg`.
- What cannot be matched exactly is skipped and reported, not guessed at.

Renaming a method or property of an interface, or of a block that implements one, also renames it in the
interface and in every other function block that implements it, so the project still builds. A method that
only shares the name is left alone.

**A rename is one undoable step.** **TC Toolkit: Undo Last Rename** (Command Palette) puts back every file
it changed, including the file name and the `.plcproj` entry.

## Generate ST

Exports your PLC projects to clean, compiler-friendly `.st` files. Run it from the editor's **Actions**
menu, the start page or the Command Palette (*TC Toolkit: Generate ST*). With several PLC projects you pick
which.

- **Where the files go**: inside each project's own folder, under `<PLC project>/ST_Files/`, in the
  project's own layout. A folder of TwinCAT files without a `.plcproj` is exported to `ST_Files/` at the
  top of the workspace.
- **How to see them**: they show up in the **PLC Objects** tree under each project's `ST_Files` folder
  right after a run. Click one to open it as text.
- **What they are not**: that folder is output, not project content. The create, delete, rename and paste
  commands of the PLC Objects view do not apply there, and its `.st` files are never read back as sources.

## Library stubs

A stub pack declares one TwinCAT library: its function blocks, functions, types and interfaces, named as
the library names them, with **empty bodies**. TC Toolkit has a free pack for each of more than 150
libraries, such as `Tc2_MC2`, `Tc2_TcpIp` and `Tc3_JsonXml`. It downloads the ones your project references
by itself. There is nothing to set up.

The same pack serves three uses:

| Use | What the packs do there |
|---|---|
| **Unit tests** | A block that uses `MC_Power`, `AXIS_REF` or `F_GetSystemTime` compiles and runs in a test, on a PC without TwinCAT. See [Test a block that calls a library](#test-a-block-that-calls-a-library). |
| **The editor** | PLC Libraries, completion and the live checks know a library this PC has no data for. See [Stubs in PLC Libraries](#stubs-in-plc-libraries). |
| **AI agents** | An agent looks up real blocks and their inputs and outputs through the MCP server, instead of guessing them. See [Library tools](#library-tools). |

### Test a block that calls a library

`FB_AxisEnable` switches a drive on through `MC_Power` from `Tc2_MC2` and sets `bReady` once `MC_Power` reports
power. A stub has no body, so its `Status` never changes by itself. Mock the instance, and the test plays the drive:

```st
SETUP
    VAR
        fb : FB_AxisEnable;   // has fbPower : Tc2_MC2.MC_Power
        ax : Tc2_MC2.AXIS_REF;
    END_VAR
END_SETUP

TEST 'ready when the drive has power'
    MOCK fb.fbPower;
    fb.fbPower.Status := TRUE;            // the drive answers
    fb(bEnable := TRUE, Axis := ax);
    ASSERT_TRUE(fb.fbPower.Enable);       // your code asked for power
    ASSERT_TRUE(fb.bReady);               // and reacted to the answer
END_TEST

TEST 'not ready while the drive has no power'
    MOCK fb.fbPower;
    fb(bEnable := TRUE, Axis := ax);
    ASSERT_FALSE(fb.bReady);
END_TEST
```

Without the mock, a stub block keeps its outputs' initial values, and a test may read them but not set them. A stub
function returns its type's default value. To choose what it returns, mock it, with its library in front if you like:

```st
MOCK_FUNCTION Tc2_System.GETBIT32 RETURNS TRUE;
```

Either way you test your own logic around the library call, not what the library itself would do.

How to write and run tests is in [Unit tests](#unit-tests).

### Where the packs come from

A test run looks at the libraries your `.plcproj` references and loads a pack for each one that has a pack:
of the version the project uses when there is one, else of the newest, and the run says so.

It compiles only the packs your code and tests really name, with what those need, so a reference you do not use costs
no time. When that does not compile, the run is repeated once with every pack, and the **TC Toolkit Tests** output says
so.

- **Source.** TC Toolkit's public releases, [tc-toolkit-stubs](https://github.com/AbuShaqra/tc-toolkit-stubs),
  with one compiled `.stlib` file per library.
- **Checked.** Each file is checked against the release's SHA-256.
- **Cached.** Packs are downloaded once into `~/.tc-toolkit/library-stubs`, refreshed at most once a day, and
  used from the cache when you are offline.
- **Visible.** While something is fetched, the status bar shows a spinner that names it: the pack index, each
  pack in turn, or a local stub being prepared. A run with everything cached never shows it.
- **Reported.** The **TC Toolkit Tests** output names the packs a run used, and the ones that describe another
  version of the library than the project pins.

### Local stub packs

A referenced library the public packs do not carry, but installed on this PC as a `.library` archive (the
library's source file), gets a **local stub pack**. The bundled compiler generates it from the archive's
declarations and keeps it in `~/.tc-toolkit/library-stubs/local/<Library>/`. PLC Libraries, completion, the
live checks and test runs use it like any other pack.

- **When it is made again**: when the installed archive changes, when a pack it depends on was replaced by
  another version, and when an update of TC Toolkit generates more declarations.
- **Descriptions**: the archive's documentation comments are written beside the pack as
  `<Library>.docs.json`, so the agent's [library tools](#library-tools) show each symbol's summary. The
  one-line library description is the installed `projectinfo` one when there is one, otherwise a generated
  summary of the declarations.
- **In the agent's list**: packs that already exist are listed. Opening the list does not generate one for
  every installed archive. An older docs file without a description is repaired from the existing `.stlib`
  and archive, without compiling again.
- **Not covered**: libraries installed only as compiled archives are not read this way.

A local pack is for compiling and unit tests on a PC only. A notice in its `.docs.json` and
`<Library>.local.json` says that it was generated locally from the installed library, holds declarations only,
is not affiliated with or endorsed by Beckhoff Automation, and grants no license to the underlying declarations.
Do not use it on a real controller, and check the library vendor's terms before you pass it on.

### Use your own packs, or none

- Set `tcToolkit.tests.libraryStubsFolder` to a folder of your own `.stlib` files to use those instead.
- Set `tcToolkit.tests.libraryStubs` to `off` to use no packs in test runs, in PLC Libraries, in completion
  and in the live checks. The agent's library tools then use only what is already cached. **Build Project still
  uses packs that were already downloaded**.

### Limits of the stubs

- **No behaviour.** The packs hold declarations only. They are for tests on a PC, never for a real controller.
- **Something may be missing.** A block input or output whose type a pack lacks is left out of it. A test that
  sets it fails to compile with a clear error rather than running wrongly.
- **The same name in two packs.** A pack brings the packs it needs with it, and two of them may declare one
  name: `MC_Power` is in `Tc2_MC2` and in `Tc3_DriveMotionControl`. In a test run the bare name can then mean
  the wrong one. Write the library in front, as in `Tc2_MC2.MC_Power`.
- **A library's own `LEN` or `ABS`.** If a library declares a function with a built-in name, the bare name in a test
  means the library's. Write `Tc2_Standard.LEN(…)` for the built-in one.
- **Build Project uses only packs that are already downloaded.** It never downloads one. See [What Build Project knows about libraries](#what-build-project-knows-about-libraries).
- **An agent's `diagnostics` tool does not use the packs.** Its `compile` tool works like Build Project.
- **Independent.** The stub packs are not made by or affiliated with Beckhoff.

## PLC Libraries explorer

Lists every library the project's `.plcproj` references, **by the namespace you type in code**. The three
names of a library often differ: TwinCAT's recipe library is `RecipeManagement` in the project file,
`Recipe Management` by title, but `Recipe_Management` in ST. So the namespace is the row label, and the
title, version and company are the description.

### Browse a library

Expand a library and its types are grouped by kind, each with a count: **Function Blocks**, **Functions**,
**Interfaces**, **Structures**, **Enumerations**, **GVLs** and **Data Types**. Expand a type to see its
fields and its **methods** with their signatures. Expand a method to see its parameters.

The kind comes from the library's own data, not from name prefixes. `E_DriveDynamicParameter` is not an
enumeration, whatever its name suggests.

The view updates itself when the `.plcproj` changes, so a library added in TwinCAT appears without a reload.

### Insert a call

Right-click a row for:

- **Insert at Cursor**: puts the namespace, the qualified type name or the method name into the pane you were
  last editing and opens the suggest list.
- **Copy Namespace** / **Copy Qualified Name**.
- **Insert Definition at Cursor**, on a function block, function or method: inserts a ready-to-fill call with
  its whole parameter list. Inputs bind with `:=`, outputs with `=>`:

```
Tc2_Standard.TON(
    IN := ,  // BOOL
    PT := ,  // TIME
    Q  => ,  // BOOL
    ET =>   // TIME
);
```

### Change or remove a reference

Right-click a library:

- **Change Library Version…**: use another installed version, or `*` for the latest one. Only the version in
  the project's `.plcproj` changes, also where the project overrides a placeholder's version. For a pinned
  library, `*` is written `newest`, as XAE does.
- **Remove Library Reference…**: asks first, naming the project and the reference. It then removes the
  `PlaceholderReference` or `LibraryReference` block, a matching `PlaceholderResolution` override and an
  `ItemGroup` left empty. The rest of the `.plcproj` stays byte for byte.

Reload the project in XAE if it is open there. To add a library, see
[Add or install a library](#add-or-install-a-library).

After a library is added or its version changed, the message offers **Update Library Definitions**, since the
definitions on this machine may no longer match. *Don't show again* turns the offer off; the setting
`tcToolkit.libraries.suggestUpdateDefinitions` turns it back on.

### Stubs in PLC Libraries

A library with no local data (a fresh clone has no `_Libraries` folder or `.tmc`) shows the definitions of
its [stub pack](#library-stubs), when there is one. The marks on a row say where its definitions come from:

| Mark | Meaning |
|---|---|
| **stub** | Everything shown comes from the stub pack. The tooltip says so too. |
| **stub for 3.3.75.0** | The stub describes that version, while your project uses another one or the latest installed. |
| **part stub** on a library | The library is known in part, for example from the `.tmc` of a build, which lists just the types your project uses. The stub pack adds the rest, and each added type says **stub**. |
| **part stub** on a type | The type is known and only gained rows. Each added row says **stub**. |

![PLC Libraries on the sample project: each library row ends in part stub, three of them with the stub's library version](images/plc-libraries-stub.png)

- The stub is of the version your project uses where there is a pack of it, else of the newest. A pack made
  from the public documentation alone does not say its version.
- **A stub never replaces a definition that is known.** After
  [Update Library Definitions](#update-library-definitions), types and parameters come from the signatures
  dump, and the stub adds only what it leaves out: struct fields, enum values, methods and properties.
- Stubs are declarations without any code, and may leave out an input or output whose type the pack lacks.
- Your local definitions show at once. The stubs follow when they are downloaded.
- `tcToolkit.tests.libraryStubs` set to `off` turns this off too.

## Add or install a library

A library must be **installed** on the PC before XAE can build with it, and **referenced** by the project
before your code can use it. *Add Library Reference…* does the second, *Install Library…* the first.

### Add a library reference

**Add Library Reference…** is in the Libraries view's title menu and in the Command Palette. It lists the
libraries installed on this machine and writes the chosen one into a project's `.plcproj`. Adding a reference
never installs a library.

1. **Pick the library.** The list is grouped by vendor, Beckhoff's first and the compiler's own system
   libraries last. Each row shows the name, the installed versions (newest first) and a short description.
   Type to filter by any of these. Libraries the project already references are not offered.
2. **Pick the version.** `*` uses the latest installed version when the project is built. Or pick one
   installed version to pin it.
3. **Check the namespace.** It is filled in from the library, and you can edit it. Some libraries, mostly
   system libraries, declare none, and you type it.

If TwinCAT XAE is open, reload the project there to see the new reference.

The command writes the two forms XAE writes: a `PlaceholderReference` that resolves to the latest installed
version, or a `LibraryReference` pinned to one exact version. An AI agent can do the same with
`add_library_reference`, and remove a reference with `remove_library_reference`: see
[Library tools](#library-tools).

### Where installed libraries are found

The list comes from XAE's installed-libraries (Managed Libraries) folder, plus every folder in
`tcToolkit.libraries.repositoryFolders`.

When `tcToolkit.libraries.managedLibrariesPath` is empty on Windows, every existing folder of these is used,
because a machine with 4024 and 4026 has both stores and a project may use libraries from either:

- the ProgramData default and its 3.1 variant;
- `%TwinCAT3Dir%\Components\Plc\Managed Libraries`;
- the `Lib` repository folder;
- what a bounded search under `%ProgramData%\Beckhoff\TwinCAT` finds.

On other platforms you must set the folder.

- **No folder found, or the set folder cannot be read**: the command says that XAE's installed-libraries folder
  could not be found, lists the paths it used or tried, and points at the setting.
- **The set folder holds no archives**: the command says so.
- **A library shows few details**: they come from the `projectinfo` file XAE keeps beside the library. An
  archive without one, for example copied into a folder of your own, may show less.

### Install a library

**Install Library…** is in the Libraries view's title menu and in the Command Palette. It installs a library
with `tcpkg`, Beckhoff's package manager. `tcpkg` is a Windows tool; elsewhere the command says so and changes
nothing.

1. **Pick the library.** The list has the libraries of the [stub packs](#library-stubs) that this machine does
   not have installed yet, each with its category. It is refreshed when the command runs, so new packs are
   included; offline, the cached list is used. With `tcToolkit.tests.libraryStubs` set to `off`, or a folder of
   your own packs, it is not refreshed.
2. **Close XAE.** The command checks that TwinCAT XAE is closed, and keeps asking with **Retry** / **Cancel**
   while it is open.
3. **Read the exact command** in the dialog. Nothing runs without **Run**.
4. **Accept the Windows admin prompt.** A non-elevated PowerShell terminal starts `tcpkg` elevated in its own
   visible console, so its output and outcome stay in front of you.
5. **Add the reference.** When `tcpkg` exits, the installed libraries are read again. If the library is there,
   a notification offers **Add Reference…**. If not, the exit code is shown, and you can try **Add Library
   Reference…** after XAE has refreshed.

**Which package installs it.** When the pack names the package, that one is used. When it does not, the command
searches your feeds with the read-only, non-elevated `tcpkg list <library> --as-json` and offers the matches.
Only when the search finds nothing does it show that command and ask for the package name.

**Credentials and feeds.** They are never asked for or stored. `tcpkg` uses your own setup, and a missing feed
is reported with `tcpkg`'s own message.

**Arguments.** `-y` is passed by default. It suppresses `tcpkg`'s own confirmation, because the dialog already
asked. Change it in `tcToolkit.libraries.tcpkgInstallArgs` if your `tcpkg` version needs something else.

**Licences.** Engineering installs work without a licence. Running the product on a target may need one. For a
TF product package, the list and the confirmation say so.

## Update Library Definitions

> **TwinCAT XAE is needed as soon as one referenced library is not installed as a `.library` archive.** Without
> XAE, the command then names those libraries and changes nothing at all, also not for the other libraries. The
> editor, the explorers, the language support and *Build Project* keep working offline.

The button at the top of the Libraries view gives TC Toolkit the full signatures of your libraries: function
parameters and return types, the inputs and outputs of function blocks your project has not used yet, and global
constants.

### Where the signatures come from

- **Libraries installed as `.library` archives** are read directly, offline, with no TwinCAT. The declarations
  are ST text in the archive itself: functions, function blocks, interfaces, type names and global lists,
  including enumerations. If every referenced library is one of these, no shell is started and no shell prompt
  appears.
- **The others**, compiled archives such as `.compiled-library-ge33`, only TwinCAT can export. The command
  drives your installed TwinCAT once to write them into a `library-signatures.xml` in the workspace, which TC
  Toolkit then reads offline.

### When XAE is used

- **It asks which XAE Shell to use, 32-bit or 64-bit**, every time. A library's signatures can differ between the
  two, visualisation libraries especially, so pick the one your project is built with. If you always use the same
  one, set `tcToolkit.libraryDefinitions.shell` and the prompt goes away.
- **It drives its own shell** and leaves any you already have open alone, including their unsaved work. A
  TwinCAT window opens briefly while it runs, for about a minute.
- **A pinned version the shell does not have installed** is replaced by the closest installed version of the same
  major release, rather than dropping the library.
- **A shell in an unusual place**: put its path in `tcToolkit.xaeShell.path4026` (64-bit) or
  `tcToolkit.xaeShell.path4024` (32-bit). A configured path that exists is the one that is driven.

![The Settings editor filtered to xaeShell.path: the XAE Shell paths for TwinCAT 3.1.4024 (32-bit) and 3.1.4026 (64-bit), with example values](images/settings-xae.png)

## Build project

*TC Toolkit: Build Project* checks a whole PLC project with a full IEC 61131-3 compiler, offline. It catches
what the live checks deliberately leave alone. By default it only checks: nothing is generated, and nothing is
written into your project. The compiler reads temporary copies, which are deleted when the run ends.

### Run a check

1. Start it from any of these:
   - the hammer (**Build**) in the editor's header, or **Build** in its **Actions** menu, for the project the open
     file belongs to;
   - the *Build project* tile on the start page;
   - the Command Palette. With several PLC projects you pick which one.
2. Read the result. Errors and warnings appear in the **Problems** panel on the object's file, with the
   component, pane and line in the message, and as squiggles in the editor panes. *Show Problems* on the summary
   notification opens the panel.
3. Click a problem's code. It opens that component and pane on the right line.

What is checked is what you see: unsaved edits, and Manual Sync edits not yet written, are included.

The status bar shows the last run's error and warning counts. Editing a component clears its results, because they
described the old text. The next run replaces them all. You can cancel a run, and it is stopped after two minutes.

It can also write the project as C++ and compile that with g++. Both are off by default: see
[C++ output](#c-output-optional).

### What it needs

**The compiler ships with the extension**: there is nothing to build or download. It runs as a separate process
under **Node.js 22 or newer**, which the command finds by itself, in this order:

1. `node` on your `PATH`;
2. on Windows, the usual install locations: the Node.js installer, nvm-windows, Volta and fnm;
3. VS Code's own runtime, when that is Node.js 22 or newer. Recent VS Code versions are.

If none is found, the command says what it tried and how to fix it: install Node.js 22 or newer from nodejs.org,
or set `tcToolkit.compiler.nodePath` to a Node.js 22+ executable.

### Compiler defines

The project's compiler defines are passed on, so `{IF defined(NAME)}` and `{IF hasvalue(NAME, 'value')}` blocks are
checked the way they build. They are read from:

- **The PLC project**: the *Compiler defines* field of its Compile settings (`NAME` or `NAME := 'value'`,
  comma-separated). When the `.plcproj` gives defines per configuration, those of the *Debug* configuration on
  *TwinCAT RT (x64)* are used.
- **The solution's System Manager / variant configuration** (`_Config/PLC/*.xti`): the active `CompilerDefines`,
  the active variant's `<Defines>` and, when *Implicit* is enabled, the active variant and group names.
- **An object's own properties**: these apply inside that object only, on top of the project's.

Values are passed exactly, numbers included. A define never becomes a variable, so a global constant of the same name
still compiles. An entry that cannot be used is listed in the *TC Toolkit Compile* output.

If a `{IF hasvalue(NAME, 'value')}` test names a define that is not set anywhere, the run reports that once at the
pragma, instead of the cascade of undeclared-variable errors from the branch it skipped:

![Build Project on MAIN with a define that is set nowhere: one warning at the pragma, in the pane and in the Problems panel](images/define-hint.png)

### What Build Project knows about libraries

The standard function blocks and functions (`TON`, `R_TRIG`, `CTU`, `LEN`, `LIMIT` …) are known to the compiler, those
of Tc2_Standard with TwinCAT's own parameter names. Calls into other libraries (Tc2_System, Tc2_Utilities, Tc3_… and third-party ones) are checked like your own, argument and
parameter names and types, from the declarations your machine has:

- **A library installed as a `.library` file**: the declarations in that file, read directly.
- **Other libraries**: the signatures written by [Update Library Definitions](#update-library-definitions), the
  project's `.tmc`, and the library archives the project references.
- **[Stub packs](#library-stubs)** already downloaded by a test run or the PLC Libraries view. Build Project never
  downloads one. A pack of the version your project uses goes before the signatures and the `.tmc`, because it knows
  more: methods, properties and structure fields. For a reference to the newest version (`*`), that is the newest one
  installed on this PC. A pack of another version only adds what the other sources do not describe.

For each run the extension writes the declarations the project uses into the run's temporary folder: interfaces only,
no library code and no library documentation. They are deleted with it. Nothing is stored or sent anywhere.

### When a library symbol is not known

- **No usable declaration** (no signatures yet, or a type the compiler does not support): an "undeclared" error about
  that symbol is not shown, and the summary says how many were left out.
- **A type your machine cannot verify**, written behind a library or type-system namespace (for example
  `GLOBAL.TcEventEntry` on a PC without that library's data): shown as an Information note, not an error, because
  TwinCAT may resolve it where the library is installed. `tcToolkit.compiler.strictLibraryTypes` makes it an error.
- **No signatures at all**: the summary suggests running *Update Library Definitions*.

### Use another build of the compiler

Point `tcToolkit.compiler.path` at its command-line file (`.cjs`). It must be of the same version as the bundled one or
newer: an older one refuses the toolkit's TwinCAT profile. The compiler is free software under the GNU GPL
v3. Its licence, source link and third-party notices are in `resources/compiler/` and
[`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md).

## Unit tests

Tests are written in Structured Text, in `*.test.st` files next to your project, for example in a `Tests/` folder.
They are never added to the `.plcproj`, so TwinCAT and XAE never compile them. A run needs no PLC and no TwinCAT: the
code is compiled and run on your PC.

### What unit tests need

- **Node.js 22 or newer**, found as for [Build Project](#what-it-needs). VS Code's own runtime is enough when it is
  Node.js 22+.
- **g++ 7 or later.** On Windows, install MinGW-w64, for example [MSYS2](https://www.msys2.org/)'s UCRT64
  environment:

  ```sh
  pacman -S mingw-w64-ucrt-x86_64-gcc
  ```

  It is [found by itself](#how-g-is-found) on your `PATH`, in MSYS2 and in the usual install folders. To use another
  one, set `tcToolkit.tests.gppPath`. While that setting is empty, `tcToolkit.compiler.gppPath` goes first.

### Write and run a first test

1. Create `Tests/FB_Counter.test.st` next to your PLC project. This example tests a block `FB_Counter` with the
   variables `Count` and `Done`. Put in your own block's names.

   ```st
   SETUP
       VAR c : FB_Counter; END_VAR
   END_SETUP

   TEST 'starts at zero'
       ASSERT_EQ(c.Count, 0);
   END_TEST

   TEST 'counts up'
       c.Count := 0;
       c.Count := c.Count + 1;
       ASSERT_EQ(c.Count, 1, 'one step');
       ASSERT_TRUE(c.Done = FALSE);
   END_TEST
   ```

2. Open VS Code's **Test Explorer**. It lists each test file and its tests.
3. Run a test, a file or everything.
4. Read the result. A failing assertion takes you to its line in the test file and reports both values.

![Test Explorer after a run: 18 of 18 passed, with one test file opened to its TEST cases](images/test-explorer.png)

You can also run them with commands: **TC Toolkit: Run All Unit Tests** runs every project's tests. **Run Unit Test
File**, in the editor title and the context menus of a `*.test.st` file, runs one file.

### What a test file holds

| Block | What it does |
|---|---|
| `TEST 'name' … END_TEST` | One test. A file has one or more. Give each a distinct name: the report matches tests by name. |
| `SETUP … END_SETUP` | Optional. Declares variables and runs before each test. |
| `TEARDOWN … END_TEARDOWN` | Optional. Runs after each test. |

All three may read and write the internal `VAR` and `VAR_TEMP` of the project's own POUs, as TwinCAT allows. A
library's internals stay hidden. A name takes single or double quotes, and `$` escapes as in any ST string.

### Assertions

Each takes an optional message as its last argument, in single quotes: `ASSERT_EQ(c.Count, 1, 'one step')`. A
failure reports both values.

| Assertion | Passes when |
|---|---|
| `ASSERT_TRUE(cond)` | `cond` is TRUE |
| `ASSERT_FALSE(cond)` | `cond` is FALSE |
| `ASSERT_EQ(actual, expected)` | the two are equal |
| `ASSERT_NEQ(actual, other)` | the two differ |
| `ASSERT_GT(a, b)` / `ASSERT_GE(a, b)` | `a > b` / `a >= b` |
| `ASSERT_LT(a, b)` / `ASSERT_LE(a, b)` | `a < b` / `a <= b` |
| `ASSERT_NEAR(actual, expected, tolerance)` | the two differ by at most `tolerance` (use it for REAL and LREAL) |

### Timers and mocks

`ADVANCE_TIME` moves the test's clock, so a `TON` fires without waiting. A mock replaces a function or a function
block, so the test decides what it returns, or counts how often it was called:

```st
TEST 'the timer fires after its preset'
    VAR t : TON; END_VAR
    t(IN := TRUE, PT := T#100MS);
    ASSERT_FALSE(t.Q);
    ADVANCE_TIME(T#150MS);
    t(IN := TRUE, PT := T#100MS);
    ASSERT_TRUE(t.Q, 'Q after the preset');
END_TEST

TEST 'a mocked function returns the given value'
    MOCK_FUNCTION F_Scale RETURNS 0.25;
    ASSERT_NEAR(F_Scale(5.0, 0.0, 10.0), 0.25, 0.0001);
END_TEST
```

Use these statements inside a `TEST`:

| Statement | What it does |
|---|---|
| `ADVANCE_TIME(T#150MS);` | Moves the test's clock forward, so timers such as `TON` see the time pass on their next call. |
| `MOCK fb;` | Replaces the FB instance `fb` (a path such as `station.cylinder` works too) with a mock: calling it no longer runs its body, the calls are counted, and the test can set its outputs. Works on a library's block too. |
| `MOCK_FUNCTION F_Name RETURNS value;` | Makes calls of the function `F_Name` return `value` instead of running it, until the test ends. For functions of your project and of its libraries (`Library.F_Name` works too). Not for methods, functions without a result, or built-in ones such as `LEN`, `ABS` and `MEMCPY`. |
| `MOCK_VERIFY_CALLED(fb);` | Fails unless the mocked `fb` was called at least once. |
| `MOCK_VERIFY_CALL_COUNT(fb, n);` | Fails unless the mocked `fb` was called exactly `n` times. |

### Test code that calls libraries

A block that uses `MC_Power` or `AXIS_REF` compiles in a test too: TC Toolkit downloads a stub pack for each library
the project references, where there is one. See [Library stubs](#library-stubs).

### How a test run works

TC Toolkit exports the project's objects to a temporary folder, compiles them with the bundled compiler, builds the
generated C++ with g++ and runs it. The compiler's messages appear in the **TC Toolkit Tests** output. Look there when
a run fails before any test starts. VS Code's **Test Results** panel shows a line per test and a summary.

**When the project does not compile,** the tests run with only the objects they need: those the tests name and what these
use in turn. An error in another object then does not stop them, and the output says how many objects were used. Start-up
code in the others, such as `FB_init` of a global instance, does not run then, so a result can differ from that of the
whole project.

When the needed objects do not compile either, the output shows their errors and counts the others. Build Project shows
them all.

- `tcToolkit.tests.timeoutMs`: the time limit for one project's run, 120000 ms by default. A run that is repeated
  has the limit again.
- `tcToolkit.tests.enabled`: turn it off to hide the tests without touching the files.

## Compare TwinCAT XML as ST

Shows what changed in an object as Structured Text. XML declarations, `Id`, GUIDs, `LineIds`, timestamps and other
metadata that changes without a code change are left out. TwinCAT spellings such as `REFERENCE TO` and `REF=` are
kept. The project must be in a Git repository.

![Compare with Git (ST) on FB_Cylinder: the committed ST on the left, the working copy on the right, with an added variable and an early return highlighted](images/st-diff.png)

### Compare an object

| Command | Where to find it, besides the Command Palette |
|---|---|
| **Compare with Git (ST)** | An open object's editor title, and the context menu of a TwinCAT file in VS Code's Explorer |
| **Compare with Index (ST)** | The context menu of a TwinCAT file in VS Code's Explorer |
| **Compare with Revision (ST)…** | An open object's editor title |

The context menu of a TwinCAT file open as text has all three.

- A renamed object (`git mv`) is compared with its old path, so only its header line differs.
- For a new (untracked) object the original side, and for a deleted object the working side, holds one line that says
  so (`// (not in HEAD)`).

### In Source Control

A TwinCAT object you click in Source Control (**Changes**, **Staged Changes**) or in the Timeline opens as the same ST
diff, in place of VS Code's diff of the XML. This needs no Git filter. Turn `tcToolkit.git.stDiffInSourceControl` off
to see the XML diff.

The **TC Toolkit ST changes** Source Control view lists the repository's changed objects and opens the same diff.

### In plain git diff

**Enable ST diffs in Git** makes `git diff` and `git log -p` show the same ST. **Disable** reverses it.

- **What it writes**: a `tcst` filter block in the repository's own `.git/info/attributes`, and `diff.tcst.*` in its
  local Git config. Neither file is tracked, so there is nothing to commit.
- **Scope**: opt-in and per clone. Linked worktrees share it.
- **From an older version**: *Disable* also removes the block an older TC Toolkit wrote into `.gitattributes`.
- **What stays raw XML**: GitHub's web view and other Git hosts. Line numbers in such a diff refer to the extracted
  text, not to the XML file.

## C++ output (optional)

[Build Project](#build-project) can also turn the PLC project into C++, and compile that C++ with g++ as a check. Both
steps are **off by default**. Turn them on under **Build** in the editor's **Actions** menu, with the small arrow on
the start page's *Build project* tile, or in the settings.

### Generate C++

`tcToolkit.compiler.generateCpp`. When the check finds **no errors**, the project is written as C++ into a
`CPP_Files` folder next to its `.plcproj` (beside `ST_Files`): `<project>.cpp` and `<project>.hpp`, one pair per PLC
project. A check with errors writes nothing. The summary and the status bar say what was written; **Open C++** opens
the file.

**Projects that use libraries** are generated too, but a library's own code is not available. Its function blocks and
functions are in the C++ as declarations with **empty bodies**, so neither the C++ nor the g++ check covers them.

- The summary says so and names the libraries as the `.plcproj` references them, for example `Tc2_Standard`. The *TC
  Toolkit Compile* output lists the library blocks used, and a comment at the top of the generated files names them.
- A library symbol with no usable declaration at all stops the generation, and so does one that needs a type the
  compiler does not support. The summary and the *TC Toolkit Compile* output name it and its library. See
  [Update Library Definitions](#update-library-definitions).

### Build with g++

`tcToolkit.compiler.buildWithGpp`. Also compiles that `.cpp` with g++, to check that the generated code builds
(`CPP_Files/<project>.o`). Nothing is linked or run. g++'s errors appear in the **Problems** panel on the generated
files (source *TC Toolkit g++*), and its full output in the *TC Toolkit Compile* output.

Turning this on turns *Generate C++* on too. Turning *Generate C++* off turns it off.

### Install g++

It must be **g++ 7 or later**: the generated C++ is C++17 and is built with `-std=c++17`. The C++ runtime headers the
build needs ship with the extension.

On Windows, install MinGW-w64: for example MSYS2's UCRT64 (`pacman -S mingw-w64-ucrt-x86_64-gcc`), or a WinLibs or
w64devkit build. The old `C:\MinGW` (mingw.org, g++ 6.3) is too old.

### How g++ is found

`tcToolkit.compiler.gppPath` wins when it is set. It may name `g++.exe` itself, its folder, or a command on your
`PATH`; a path pasted with quotes is fine. Otherwise the first g++ that is 7 or later is used, looking in this order:

1. `g++` on your `PATH`.
2. On Windows, MSYS2: wherever its installer put it (read from the Windows list of installed programs), or in
   `C:\msys64`, `D:\msys64`, `C:\tools\msys64` (Chocolatey), `%USERPROFILE%\msys64` or Scoop's folder. Its UCRT64,
   MINGW64 and CLANG64 environments come first.
3. The usual install folders: `C:\MinGW`, WinLibs, w64devkit, Chocolatey's mingw.
4. MSYS2's own `usr\bin` g++.

The start page's Settings card shows which g++ that is.

**TC Toolkit: Detect g++** looks again, but never replaces a value you set. If the setting names an old g++, clear it
or set the new path after installing a newer one; *Detect g++* then names the newer g++ it finds. Turning *Build with
g++* on fills an empty setting only with a g++ 7 or later, so a newer g++ installed later is found by itself.

![The Settings editor filtered to gppPath: the g++ for Build with g++ set to an example MSYS2 path, and the g++ for the tests left empty](images/settings-gpp.png)

### When g++ is missing or too old

- **No g++ found**: the C++ is still written, and the summary offers the setting and, while the setting is empty,
  *Detect g++*.
- **Older than 7**: it is not run. The summary says "g++ 6.3.0 is too old: the generated C++ needs g++ 7 or later."
  and offers the same.
- **MSYS2 is there, but none of its environments has g++**: *Detect g++* and the start page say so: "MSYS2 is
  installed at C:\msys64 but has no g++: in the MSYS2 UCRT64 shell run pacman -S mingw-w64-ucrt-x86_64-gcc".

### IntelliSense on the generated C++

With Microsoft's **C/C++** extension installed, TC Toolkit tells it how to read the files in `CPP_Files`, so the
generated `.hpp` no longer shows "cannot open source file iec_types.hpp". Without the C/C++ extension nothing changes.
It passes on:

- the include path: the compiler's runtime headers that ship with the extension, and the `CPP_Files` folder;
- the language, C++17;
- the g++ above as the compiler. If that is older than 7, the C/C++ extension keeps its own default compiler.

The C/C++ extension uses a provider only when it is **selected** for the folder. It picks TC Toolkit by itself when all
of these hold: the folder has no `.vscode/c_cpp_properties.json`, no `C_Cpp.default.*` setting is set, and no other
provider (CMake Tools, Makefile Tools, …) is installed.

Otherwise TC Toolkit asks, once per workspace folder, after C++ is generated or a `CPP_Files` file is opened:
*IntelliSense for the generated C++ needs TC Toolkit as the C/C++ configuration provider.*

- **Use TC Toolkit** sets `C_Cpp.default.configurationProvider` for that folder, in its `.vscode/settings.json`.
- **Not now** asks again in a later session.
- **Don't ask again** stops it.

A `c_cpp_properties.json` that names another provider wins over that setting, so TC Toolkit does not touch the file and
offers to open it instead. It does so also when only one of its other configurations names another provider: the
configuration picked in the C/C++ status bar is the one that counts, and TC Toolkit cannot see which one that is.

### Select the provider by hand

1. Do one of these:
   - run **C/C++: Change Configuration Provider…** and pick *TC Toolkit*;
   - set `"C_Cpp.default.configurationProvider": "a-abushaqra.twincat-plc-toolkit"` in the workspace settings;
   - if the folder has a `.vscode/c_cpp_properties.json`, put
     `"configurationProvider": "a-abushaqra.twincat-plc-toolkit"` (or `"TC Toolkit"`) into the configuration that is
     active in the C/C++ status bar: by default the one named `Win32` on Windows, else the last.
2. Run **C/C++: Reset IntelliSense Database** if the old errors stay.

The id must match exactly. The C/C++ extension finds no provider for a value in another case or with spaces around it.

**To see whether it works**, open the **TC Toolkit C/C++** output channel. It gets a line each time the C/C++ extension
asks TC Toolkit for a file, and nothing else. No channel, or no line there, means the provider is not selected.

### What happens to CPP_Files

`CPP_Files` is output, like `ST_Files`. It is shown read-only in the PLC Objects tree and is never read back as a
source.

- **Your files are safe.** The extension only ever replaces or deletes files there that **it** wrote and that nobody
  changed since. It keeps a small record, `.tc-toolkit-generated.json`, in the folder. A file of the same name you made
  or edited is left alone, and the summary says so. A Git checkout that only changes line endings does not count as an
  edit.
- **Renaming the `.plcproj`** removes the old project's files.
- **`.gitignore`**: one is written there that lists the generated files, so they are not committed by accident. You may
  delete it, and it is not written again. A `.gitignore` of your own there is never touched.

## Build and activate through XAE

On Windows with **TwinCAT XAE** installed, you can build the real solution with XAE's own compiler and the project's
real libraries, and activate it on a runtime of this PC. TC Toolkit drives XAE's own Automation Interface from
PowerShell.

Start either command from the Build group of the editor's **Actions** menu, the start page, the title bar of the editor
tab or of the PLC Objects view, or the Command Palette: *TC Toolkit: Build through XAE (requires TwinCAT)* and *Build
and Activate through XAE… (requires TwinCAT)*.

These commands never save the solution and the `.tsproj`.

### Build through XAE

- **Headless by default.** The XAE Shell runs hidden with its UI suppressed. To watch it for the whole build, tick
  **Show the XAE window** in the Build group of the Actions menu (`tcToolkit.xaeBuild.showWindow`). The **TC Toolkit
  XAE Build** output channel says which mode was asked for and which ran, read back from the shell (`SuppressUI` and
  `MainWindow.Visible`).
- **Errors** go to the Problems panel (source *TC Toolkit XAE build*) and the editor panes. Where XAE's error list does
  not say exactly where an error is, the entry ends with *(location approximate)*. The full output is in the channel.

### Activate on a runtime

1. *Build and Activate through XAE…* lists the runtimes of this machine: the real-time one and any user-mode runtimes.
   *TC Toolkit: Show Activation Targets* prints the same list. Pick one. Only runtimes of this machine can be chosen.
2. Confirm. The dialog names the target every time: the PLC running there stops, and TwinCAT restarts. Nothing runs
   before you confirm.
3. Answer XAE's own dialogs, if any. The XAE window is always shown during activation, even in headless mode, because
   activation can raise a licence (for example a trial licence) or full-download dialog. TC Toolkit never answers it
   for you.

**The PLC starts by itself.** Every activation also installs each PLC project on the target as a **boot project with
autostart**. The PLC loads its program and starts on activation and after every restart of the runtime, with no log-in
from XAE. The output channel names each boot project and the PLC's state after the restart.

If a boot project cannot be installed, the activation is still reported, with a warning that the PLC has no program and
must be started from XAE. The project's own *Autostart Boot Project* setting is not changed on disk.

### Cancel, timeouts and problems

- **Cancel** closes the solution without saving and quits only the XAE Shell this build started. It is refused while the
  target is being activated: stopping then could leave the runtime in CONFIG.
- **A build that takes too long** stops after `tcToolkit.xaeBuild.timeoutMinutes`. A headless build that shows no
  progress for `tcToolkit.xaeBuild.stallMinutes` offers to run again with the window shown.
- **TwinCAT's ADS DLL is not found.** The check that the target is in RUN after activation, and the AmsNetId check of a
  user-mode runtime, read ADS through `TcAdsDll.dll`. If it is missing, the result says so and offers **Open Setting**
  for `tcToolkit.adsDll.nativeDllFolder`. See [ADS DLL paths](#ads-dll-paths).

### What it does not do

Remote targets, building a single PLC project of a multi-project solution, and writing routes.

## Online monitoring (live values, write, PLC Watch)

Connect to a running PLC over ADS, see its variables' values in the editor, watch chosen variables and, when you allow
it, write a value.

![MAIN online: PLC Run and Online in the header, and live values next to the variables in both panes (simulated PLC)](images/online.png)

By default this uses the ADS router of the TwinCAT installation (XAE or XAR) on this PC, so the PLC is reached exactly
as XAE reaches it. A PC without TwinCAT can use [direct mode](#connection-modes) instead.

### Go online

1. Run *TC Toolkit: Go Online…* from the Command Palette, or the plug button on the **PLC Watch** view.
2. Choose the target: **Local runtime** (the PLC on this PC), a target used before, or *Enter AMS Net ID…* and type one
   (`5.12.34.56.1.1`, optionally with a port, `:851`). The port defaults to 851, the first PLC runtime
   (`tcToolkit.online.adsPort`).

You can cancel going online from its notification. *Go Offline*, also in the status-bar item's menu, closes the
connection. The status bar shows the target, the PLC state, the code check and whether forces are active.

### Reach a PLC on another machine

Routes are set up in XAE, never here. TC Toolkit never creates routes and stores no credentials.

1. In XAE, add the route as you would for XAE itself: *SYSTEM → Routes → Add Route*, or *Choose Target System → Search
   (Ethernet)*. Find the PLC and add the route. It is created on both sides.
2. In TC Toolkit, go online, pick *Enter AMS Net ID…* and type the PLC's AMS Net ID.

### Live values

While online, each variable's value is shown next to it: at the end of the line in the declaration pane, right after the
variable in the implementation pane. Values refresh every 500 ms (`tcToolkit.online.inlinePollInterval`) while the editor
is visible. Dimmed values mean the PLC is not in Run, or the connection is being restored.

| Shown next to the code | Not shown there |
|---|---|
| PROGRAM variables | Structures, FB instances and whole arrays: add them to the Watch view |
| Global variables (`GVL.x`) and members reached through them (`GVL.fbStation.nState`) | Method and function locals, `VAR_TEMP` and `VAR_IN_OUT` variables: they have no ADS symbol, and XAE needs a breakpoint for them too |
| Array elements with a constant index (`aValues[3]`) | Properties |
| A FUNCTION_BLOCK's variables, through one of its instances on the PLC | A variable the PLC does not know |

- **Several instances of a function block**: the first is used and you are told. *TC Toolkit: Select FB Instance for
  Online Values…* changes it.
- **Every name is checked** against the PLC's own symbol table first. A variable whose type on the PLC differs from its
  declaration shows *type differs* instead of a value.

### PLC Watch

Right-click a variable in the editor → **Add to PLC Watch**. Or use the **+** on the view and type an ADS path
(`MAIN.fbStation.nState`). The view comes to the front when you add a variable. Structures and FB instances expand into
their members. The list is kept per workspace.

- **Where it is**: in its own tab in the bottom panel, next to the Terminal. Set `tcToolkit.online.watchLocation` to
  `sidebar` to show it in the TC Toolkit sidebar, under PLC Objects.
- **How it updates**: each watched variable is one ADS notification on change (`tcToolkit.online.watchCycleTime`,
  200 ms). Expanding one costs no more.
- **How many**: at most `tcToolkit.online.maxNotifications` (100) are active. Past that, entries show *notification
  limit reached* and you are told once. Beckhoff recommends at most 550 per device.

### Start and stop the PLC

While online, use **Start PLC** / **Stop PLC** in the editor's **Actions** menu, in the **PLC Watch** title bar, or in
the Command Palette (*TC Toolkit: Start PLC…*, *Stop PLC…*).

- **It follows the PLC state** the status bar shows: **Stop** while the PLC is in Run, **Start** while it is in Stop.
- **It is disabled** in any other state (Config, Error, not read yet, the connection being restored) and while a start or
  stop is running. The menu entry's second line and the button's tooltip say why.
- **It always asks first**: *Stop the PLC on Local runtime (localhost:851)?* or *Start the PLC on …?*, with one confirm
  button. The target and the outcome are logged to the **TC Toolkit Online** channel. A failure shows the ADS error.

This is ADS WriteControl Run/Stop on the PLC's port, the same as XAE's start and stop buttons. It does not depend on
`tcToolkit.online.allowWrites`.

### Write a value

Writing is **off by default**. A write sets a value once, and the PLC program may overwrite it in its next cycle. It is
**not a force**: TC Toolkit cannot force. Forces are set in XAE.

1. Turn on `tcToolkit.online.allowWrites` in your **user** settings. A workspace's settings cannot turn it on.
2. After going online, enable writes for that online session. You are asked the first time, or run *TC Toolkit: Enable
   Writes for This Online Session*. Going offline turns them off again.
3. Right-click the variable → **Write Value…**, or use the pencil in the Watch view, and type the value.
4. Confirm the dialog. It names the target with its AMS address, the variable, the current and the new value and the PLC
   state.

*Write Value…* is offered only in editors of the PLC project the PLC runs. Every write, and every refused or cancelled
one, is logged to the **TC Toolkit Online** output channel. A write is refused:

- while any TwinCAT editor has unsaved edits;
- while the code check below does not pass;
- when the variable's type differs, and for anything but a single value;
- when you went online to another target while the write's dialogs were open.

### The code check

Before showing values and allowing writes, TC Toolkit checks that the PLC runs your code. It compares:

1. the project name the PLC reports with your PLC projects. A different name hides the values.
2. the variables of your project's last build (its `.tmc`) with the variables on the PLC.
3. whether a source file changed after that build. The build time is the newest of the `.tmc` and
   `_CompileInfo\*.compileinfo`, which XAE writes on every build. The `.tmc` alone is rewritten only when a variable
   changes.

Writes need all three.

**What it cannot see**: that only code inside a POU changed and was built but not downloaded. XAE compares an internal
compile id that is not available over ADS. Download from XAE before writing.

**Forces.** If forces are active on the target (set from XAE), the status bar says *Forces active*. Runtimes before
TwinCAT 3.1.4026.21 do not report forces; the tooltip then says so.

### Connection modes

| Mode | TwinCAT on this PC | How the PLC is reached |
|---|---|---|
| `router` (the default) | XAE or XAR is needed | Through the AMS router on this PC |
| `direct` | Not needed | Straight to the PLC, which needs a static route to this PC's AMS Net ID |

To use direct mode:

1. Create a static route to this PC's AMS Net ID, in XAE or on the PLC.
2. Set `tcToolkit.online.connectionMode` to `direct`.
3. Fill in the three `tcToolkit.online.direct.*` settings: the PLC's address, this PC's AMS Net ID and the local ADS
   port.

Direct mode is never used unless you choose it. Do not use it from a PC that also runs XAE against the same PLC: the PLC
accepts one ADS connection per client address, so it can drop XAE's connection.

Reaching a router other than this PC's (`tcToolkit.online.routerAddress`, for example from Remote-SSH or WSL) is
untested.

### TwinCAT 3.1.4026 user-mode runtime

A 4026 **user-mode** runtime is the default on Windows 11 with Hyper-V or virtualization-based security on. Its router
refuses the TCP connection the ADS library TC Toolkit uses.

On Windows, TC Toolkit then switches by itself to TwinCAT's own ADS DLL (`TwinCAT.Ads.dll`, installed with XAE or XAR),
through a hidden Windows PowerShell helper, and says so in the *TC Toolkit Online* output channel. Everything above works
the same way through it. Watch entries are polled rather than pushed by the PLC.

**Which AMS Net ID.** In user mode the PLC runs under the **runtime's own AMS Net ID**, not the router's. So *Local
runtime* first looks up the user-mode runtime on this PC: it reads the runtime's configuration and checks that the
runtime is running. This takes a second or two and shows a progress notification. It then goes online to that Net ID and
names it in the *TC Toolkit Online* channel.

- **Several runtimes**, or a possible kernel-mode runtime next to it: it asks which one.
- **No running runtime's Net ID can be confirmed**: it uses the router as before. If that fails, the message says why.
  Then use *Enter AMS Net ID…* with the Net ID printed in the runtime's console window (`AmsNetId: …`), for example
  `10.0.0.4.1.1`.

**When the helper cannot start** (no `TwinCAT.Ads.dll` found) or cannot reach the PLC either, the message names both
failures. A DLL that was not found names its setting, with **Open Setting**: `tcToolkit.adsDll.dotNetLibrary` for
`TwinCAT.Ads.dll`, `tcToolkit.adsDll.nativeDllFolder` for `TcAdsDll.dll`. See [ADS DLL paths](#ads-dll-paths).

Other workarounds: monitor a PLC on another machine, or run the PLC in a kernel-mode runtime. For the latter the ADS
library documents `tcpkg config set -n xarMode -v KM`, with Hyper-V and Memory Integrity off; this is not confirmed by
Beckhoff.

## AI agents (MCP server)

TC Toolkit ships an MCP server, `tc-toolkit`. It lets a coding agent read, check and change PLC objects **through the
toolkit's own engine** instead of hand-editing the XML, and look up library blocks in the
[library stubs](#library-stubs) instead of guessing them. It works with Claude Code, Cursor, Windsurf, Claude Desktop,
Codex and VS Code's own agent mode (Copilot).

Every change goes through the same code as the editor and the PLC Objects explorer. Only the edited CDATA block
changes, GUIDs and `LineIds` stay as TwinCAT wrote them, and a created or deleted object is registered in, or removed
from, the `.plcproj` in the same step. The server runs on your machine. The agent's client starts it, whether or not
VS Code is open.

### Connect an agent

1. Run **Connect AI Agent…**: the sparkle button in the **PLC Objects** view's title bar, the tile in the start page's
   **AI agents** card, or **TC Toolkit: Connect AI Agent…** in the Command Palette.
2. Pick one or more clients.
3. Confirm the dialog. It lists each file and whether the entry is added or updated.
4. **Restart the client**, or its MCP servers, to load the entry.

**Copilot (VS Code's agent mode)** needs no entry. Where your VS Code supports MCP server providers (1.101 or newer),
the server is offered as **TC Toolkit** for the first workspace folder.

### Which file is written for each client

TC Toolkit adds a `tc-toolkit` entry to the client's MCP configuration and leaves the other servers there alone. If the
entry is already there, only its command and arguments are updated, and anything you added to it is kept. What it wrote is
listed in the **TC Toolkit AI Agents** output channel (*Show Details*), and *Open File* opens the file.

| Client | File written | Which folder the server works on |
|--------|--------------|----------------------------------|
| Claude Code (user) | `~/.claude.json` | the folder Claude Code runs in |
| Claude Code (this project) | `.mcp.json` in the workspace folder | the folder Claude Code runs in |
| Cursor | `~/.cursor/mcp.json` | the folder Cursor opened |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | the folder Windsurf names to it |
| Claude Desktop | `claude_desktop_config.json` in Claude's app-data folder | the workspace folder you pick (the entry names it) |
| Codex | `~/.codex/config.toml` (or under `CODEX_HOME`) | the folder Codex runs in |

- *Claude Code (this project)* and *Claude Desktop* need an open workspace folder. A project `.mcp.json` names paths on
  your machine.
- The file keeps its permissions, a configuration that is a symbolic link stays one, and a new file is readable by you
  only.
- A file TC Toolkit cannot read safely is not touched, for example JSON with comments, or a Codex TOML shape it cannot
  change line by line. The message offers **Copy Entry**, so you can paste it yourself.

### Which project the server works on

The server works on one **project root**, the first of these:

1. the folder named in the entry (`--root`). It is used as it is, whatever it holds, and the others are not tried;
2. the folder the client runs in, if it holds a TwinCAT project;
3. the first folder the client names to it that holds one.

The last two are never your home folder or a drive root. With none, every tool says so: see
[Troubleshooting](#troubleshooting-the-connection). Nothing outside the root is read or written. An object a `.plcproj`
names outside it is left out, and the tool says how many were.

### After an update of TC Toolkit

You need no new entry. All entries start `~/.tc-toolkit/mcp/launch.js`, a small launcher. It starts the server of the TC
Toolkit version you have installed **now**. TC Toolkit writes the launcher and a `config.json` each time it starts and
whenever you change a `tcToolkit.*` setting. See
[what `~/.tc-toolkit` holds](#what-tc-toolkit-holds-and-protecting-it).

### Settings the server uses

The server reads the settings of the last VS Code window that started or changed a setting, through `config.json`. Every
`compile` and `xae_build` result lists each setting it used, its value and where it came from.

- **A compiler or XAE build setting** changed in VS Code reaches the server at its next `compile` or `xae_build`. A
  changed `tcToolkit.diagnostics.*` switch does when the server next starts.
- **A setting you never set in VS Code** can come from the server's environment instead: a variable named after it, such
  as `TC_TOOLKIT_COMPILER_NODE_PATH` for `tcToolkit.compiler.nodePath`, set in the client's entry.
- **The XAE permission** is the exception. Only VS Code's user setting can give it once `config.json` exists. If that
  file is damaged, XAE builds stay off.
- **Node.js**: `compile` needs Node.js 22 or newer, found as for [Build Project](#what-it-needs). The server itself needs
  Node.js 18 or newer, else VS Code's own runtime is used.

### Remote windows

In a remote window (WSL, SSH, a dev container) the extension runs on the remote machine, with its own home folder.

- **Desktop clients** (Cursor, Windsurf, Claude Desktop) are refused there, because their configuration would land on the
  remote machine. Run the command from a local window for them.
- **The unsaved-edit protection does not reach a server on your own machine**: it cannot see the remote window's list. A
  server started inside the same remote (an agent run in its terminal, or Copilot) does. Save before letting a local agent
  write to a remote project.
- **The build confirmation dialog does not reach a server on your own machine** either: the window and the server must
  share a machine's home folder. The client's own form is used where it has one.

### Troubleshooting the connection

The launcher and the server write their messages to the client's MCP log (stderr), each starting `[tc-toolkit]`. After
changing the entry, restart the client's MCP server.

| Message | What to do |
|---------|------------|
| `cannot read …/config.json …` | TC Toolkit has not run on this machine yet: start VS Code with TC Toolkit once (open a TwinCAT project folder), then restart the client's MCP server. |
| `… is not a TC Toolkit config of format …` | Same: starting VS Code with TC Toolkit rewrites it. |
| `the TC Toolkit install recorded in … is gone … no copy of the same or a newer version was found` | TC Toolkit was uninstalled or downgraded. Start VS Code with TC Toolkit once, then restart the server. |
| `… is gone …; using … from the same extensions folder.` | Only a note: an update replaced the recorded install. Starting VS Code once records the new one. |
| `WARNING: … USING ANOTHER EDITOR'S COPY: …` | The server runs from another editor's TC Toolkit. Start the editor you use with TC Toolkit once. |
| `this runtime is Node …; the TC Toolkit MCP server needs Node 18 or newer` | Run **Connect AI Agent…** again (it picks a usable runtime), or point the entry at a newer `node`. |
| A tool answers `No project root. Start the server with --root <dir> …` | The client's folder holds no TwinCAT project within reach. Start the client in the project folder, or add `--root <folder>` to the entry's arguments. |
| A write answers `… (unsaved changes, in the VS Code window of …)` | Save or discard your edits in that window, then let the agent try again. |
| `xae_build` answers `XAE builds are off …` | Expected: turn on `tcToolkit.mcp.allowXaeBuild` in your user settings if you want agents to build. |
| `xae_build` answers `… not confirmed …`, `… declined …` or `… dismissed the confirmation …` | The message says what your client answered. If you were asked, tick **Build now** and accept. If you were never asked, your client cannot show the form: turn off `tcToolkit.mcp.confirmXaeBuild` in your user settings (the agent may then build without asking each time). |
| Copilot does not list **TC Toolkit** | Your VS Code is older than 1.101 (it has no MCP server providers). |

## What an agent can do

The server tells the agent its rules when it connects. As resources, it serves the project guide (the TwinCAT file formats,
the edit rules and the Structured Text facts that most often trip tools up) and the build guide.

### The tools

| Group | Tools | What they do |
|-------|-------|--------------|
| Read and navigate | `list_projects`, `list_objects`, `read_object`, `find_symbol`, `references`, `hover` | List the PLC projects and their object trees; read a component's declaration and implementation with the editor's pane line numbers; find where a project symbol is declared and every use of it. |
| Look up libraries | `suggest_libraries`, `list_libraries`, `find_library_symbol`, `get_library`, `get_library_symbol` | Find the library for a task, and read a block's real inputs, outputs and types from its [stub pack](#library-stubs). See [Library tools](#library-tools). |
| Change library references | `add_library_reference`, `remove_library_reference` | Add an installed library to a `.plcproj`, or remove a reference. See [Library tools](#library-tools). |
| Check | `diagnostics`, `compile` | The language checks the editor shows, and the bundled compiler's full check of a project, which can also try its C++ generation. Details below. |
| Tests | `write_test`, `list_tests`, `run_tests` | Create or replace a sidecar `*.test.st` file, list a project's test cases, or compile the project and run them with g++. The first two never add anything to the `.plcproj`. `run_tests` is **off unless you [allow it](#test-runs-by-an-agent)**. |
| Review diffs | `list_st_changes`, `st_diff` | The repository's changed TwinCAT objects, and one object's Structured Text on two sides (HEAD, a revision or the index against the working tree) with the XML metadata stripped: the same view as **Compare with Git (ST)**. Read-only. |
| Write | `write_object`, `create_object`, `create_member`, `create_folder`, `delete` | Replace a declaration or implementation; create function blocks, programs, functions, interfaces, GVLs and structures, methods, properties (Get and/or Set) and actions, physical and virtual folders; delete any of them. |
| Build | `xae_build` | Build the solution in the XAE Shell, headless. **Off unless you [allow it](#xae-builds-by-an-agent)**. |
| Set up | `create_project`, `install_agent_guide`, `install_build_script` | Create a new solution with one PLC project from the same templates as *Create New Project*; copy the project guide into your project as `CLAUDE.md` or `AGENTS.md`, and the headless build script into `Scripts/`. None of them overwrites a file. |

Clients that show MCP prompts also get two: **review-plc-change** (checks, then compile, then a summary) and
**add-function-block** (a guided create).

### How an agent checks its work

Both checks read the files **as saved on disk**.

- **`diagnostics`** runs the editor's language checks. They are advisory. It works without the library stubs, so a
  library this machine has no data for is reported as unknown here.
- **`compile`** is the same check as **Build Project**.
- **`compile` with `generateCpp`** also tries to generate the project's C++ once the check has no errors. The agent learns
  that it works, or gets the errors that stop it, with file, component and line where they are in your code, and which
  library symbols have no declaration on this PC. Ask for it when the project should run as C++: a clean check alone does not
  promise that. The C++ is only a trial: nothing is written into your project. To keep the files, turn on
  [*Generate C++*](#generate-c) for **Build Project**.

A write is refused, with the reason:

- when the file changed since the agent read it (`write_object` needs the version `read_object` printed);
- when a name is not a valid identifier, or is a keyword or elementary type name;
- when an object or member of that name exists;
- when the code could not be stored in the file.

Each write says what it changed, and `write_object` returns the file's language checks.

### What an agent cannot do

- **Rename.** A rename is never a find-and-replace: it reaches visualizations, task configurations and other projects. The
  server has no rename tool yet. Rename in VS Code (PLC Objects → *Rename*), or tell the agent to leave it to you.
- **Activate a configuration, go online, write values or start/stop a PLC.** The agent never touches a running machine;
  `xae_build` only builds.
- **Edit anything but Structured Text objects**: no visualizations, task configurations, `.tsproj` or I/O, and no
  implementation in a language other than Structured Text. The `.plcproj` changes only as a side effect of a create or
  delete, or through the two library reference tools.
- **Move or copy objects.** Create and delete only.

## Library tools

An agent that writes PLC code has to know which library has a block, and its exact inputs and outputs. The MCP server
answers that from the public [library stub packs](#library-stubs), the same ones the unit tests use. So the agent works
from the real declarations of more than 150 libraries instead of guessing names and pins. You need no TwinCAT and no open
project for a lookup.

### An example

You ask: *"Write a function block that switches a servo axis on and moves it to an absolute position."* These are real
answers of the server, with stub packs 0.10.0, shortened where you see `…`.

First the agent asks which library is made for the task:

```text
suggest_libraries  task: "switch a servo axis on and move it to an absolute position"

Libraries for "switch a servo axis on and move it to an absolute position":
1. Tc2_MC2 — PLCopen motion control for NC axes: enable, home, move absolute/relative/velocity, stop, gearing, camming hooks and axis status via AXIS_REF.
…
2. Tc2_Hydraulics — Positioning for hydraulic axes: power, home, move, stop, encoder and valve handling, with PLCopen-style blocks.
…
```

Then it checks the name it has in mind. A wrong guess is corrected before it reaches your code:

```text
find_library_symbol  name: "MC_PowerOn"

No library declares "MC_PowerOn" in the stub packs.
Did you mean: MC_Power?
…
```

Then it reads the declaration:

```text
get_library_symbol  name: "MC_Power"  library: "Tc2_MC2"

Library: Tc2_MC2 (pack version 0.10.0)
Describes library version: 3.3.75.0 (the project may use another one)
Symbol: MC_Power
Folder: POU
Kind: FUNCTION_BLOCK
Summary: Enables or disables an NC axis while Enable is TRUE, for both or one travel direction, and sets its velocity override.
Public page: https://infosys.beckhoff.com/content/1033/tcplclib_tc2_mc2/70049419.html
Declaration:
FUNCTION_BLOCK MC_Power
VAR_IN_OUT
    Axis : AXIS_REF;
END_VAR
VAR_INPUT
    Enable : BOOL;
    Enable_Positive : BOOL;
    Enable_Negative : BOOL;
    Override : LREAL := 100;
    BufferMode : MC_BufferMode;
    Options : ST_PowerOptions;
END_VAR
VAR_OUTPUT
    Status : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : UDINT;
END_VAR
END_FUNCTION_BLOCK

Note: this is a stub declaration (no behaviour).
```

It does the same for `MC_MoveAbsolute`, writes the block, and can write a unit test for it. The test compiles against the
same pack: see [Test a block that calls a library](#test-a-block-that-calls-a-library).

### Which tool answers what

| Question | Tool | What comes back |
|------|------|-----------------|
| Which library do I need for this task? | `suggest_libraries` | Libraries ranked for a task such as "read a drive parameter over SoE", each marked as referenced by your `.plcproj`, installed but still to add, or not installed. |
| Which libraries are there? | `list_libraries` | The libraries, filtered by category or keyword, each with a one-line description and its dependencies. |
| Where is this block declared? | `find_library_symbol` | The library that declares a block, type, interface or global, and its folder (DUT, GVL, ITF or POU). |
| What is in this library? | `get_library` | Its description and its contents, grouped by folder. |
| What are this block's inputs and outputs? | `get_library_symbol` | The full declaration (inputs, outputs, types and defaults), the library version it describes where the stub pack says, and a link to the vendor's public documentation. |
| Add this library to my project | `add_library_reference` | Adds an **installed** library to a project's `.plcproj`, unpinned or pinned to an installed version, with the namespace. It never installs anything and never runs `tcpkg`. |
| Remove this library from my project | `remove_library_reference` | Removes a reference, found by its Include, title, placeholder or namespace: the reference block, a matching `PlaceholderResolution` override and an `ItemGroup` left empty. |

Every answer about a library's contents says that it comes from a stub: the declaration only, with no behaviour.

### What needs an open project

Only `add_library_reference` and `remove_library_reference`. They write the `.plcproj` and refuse while that file has
unsaved edits in the editor. `suggest_libraries` reads the project when there is one, to mark which libraries it already
references. The other tools are read-only, and the only file they write is the pack cache.

### When the library is not installed

`suggest_libraries` reads the installed libraries too. Where it cannot read them, it says that the state is unknown. For a
library that is not installed, it prints the `tcpkg install` command, or a `tcpkg list` search when the package is unknown.
If `tcpkg` is not found, a note says to set `tcToolkit.libraries.tcpkgPath`.

An agent must show you that command and never run it. Only [**Install Library…**](#install-a-library) runs `tcpkg`, after
your confirmation.

### What is downloaded for a lookup

- **Only small files, first.** A pack's `<Lib>.docs.json` holds the one-line library description, the public page, and each
  symbol's folder, kind, owner, summary and link. For a pack that has one, only that file is fetched to search, not the
  whole `.stlib`.
- **Older packs**, or a cache from before the docs existed, have none. Their `.stlib` is downloaded when it is searched.
  Names, folders, kinds and declarations then come from its manifest and Structured Text, and the answer says that
  descriptions and links are not available.
- **Same cache, same check** as for the unit tests: `~/.tc-toolkit/library-stubs`, and the index's SHA-256. Offline, the
  cached index and packs are used, with a note.
- **[Local stub packs](#local-stub-packs)** that already exist are listed too, each with its automatic description and
  symbols.

### Settings of the library tools

- The lookup tools follow the unit tests' settings: `tcToolkit.tests.libraryStubs` (`download` by default; `off` uses only
  what is already cached) and `tcToolkit.tests.libraryStubsFolder` (a folder of `.stlib` files).
- `add_library_reference` and `suggest_libraries` read `tcToolkit.libraries.managedLibrariesPath` and
  `tcToolkit.libraries.repositoryFolders` to find the installed libraries.
- `suggest_libraries` also reads `tcToolkit.libraries.tcpkgPath` and `tcToolkit.libraries.tcpkgInstallArgs` for the install
  command it prints.

## Agent safety

What protects your work and your machine while an agent uses the [MCP server](#ai-agents-mcp-server):

| What | By default |
|---|---|
| Overwriting your unsaved edits | The write is refused. Exception: a server on your own PC does not see the edits in a [remote window](#remote-windows). |
| Deleting objects | Allowed, and **permanent**. Keep the project in version control. |
| Running unit tests (`run_tests`) | Off, until you turn on `tcToolkit.mcp.allowTestRun`. |
| Building through XAE (`xae_build`) | Off, until you turn on `tcToolkit.mcp.allowXaeBuild`. Each build is then confirmed by you where something can ask. |
| Activating, going online, writing PLC values | Not possible. There is no tool for it. |

### How your unsaved edits are protected

Each VS Code window lists the files you have unsaved changes or unsynced pending edits in, at once and every 30 seconds
(in `~/.tc-toolkit/mcp/unsaved-edits/`). Every write tool refuses a listed file, or a folder holding one, names the window
and tells the agent to ask you to save or discard first.

- A closed window's list goes with it. A crashed window's stops counting once its process is gone, within two minutes at
  the latest.
- `diagnostics`, `compile` and `xae_build` check the files as saved on disk. `compile` and `xae_build` name the files
  whose unsaved edits they did not see.

### When a file still changes under your edits

Another program, a `git checkout`, or an agent the list does not reach (see [remote windows](#remote-windows)) can change a
file you have pending edits in. The editor keeps your edits and tells you: *"… changed on disk since your unsaved edits
were made. Your edits are kept; nothing was overwritten."* Choose:

- **Keep My Edits**: they stay pending over the new text. A save writes them over the blocks they touch and keeps the other
  changes on disk.
- **Compare**: a diff of the file on disk against the file with your edits.
- **Discard My Edits**: asked once more.

Saving while the conflict is open asks first (**Save My Edits** / **Compare**). An edit whose method, property or action is
gone from the file is never dropped silently: *Compare* shows its text, and it stays until you discard it. A file open with
no unsaved edits simply shows the new text.

### Deletes are permanent

The agent's `delete` removes files and folders outright, not to the trash. (The PLC Objects explorer's own *Delete* uses the
trash.) Recovery is through version control, so keep the project in Git or another VCS, and commit before letting an agent
restructure it. `delete` never removes a `.plcproj`, a folder holding one, or the project root.

Rename is not available: an agent that renames by editing text breaks references the toolkit's rename would have followed.

### Test runs by an agent

`run_tests` compiles the project, and builds and runs the generated C++ with g++ on your machine. So it is refused unless you
turn on `tcToolkit.mcp.allowTestRun` in your **user** settings (*Settings → AI Agents*). A workspace's settings cannot turn it
on, and once TC Toolkit has written `config.json`, the server's environment cannot either. A run ends with the compiler's JSON
report for each project.

`list_tests` is always available. It returns the compiler's JSON listing of the `*.test.st` cases: it analyses the project but
builds and runs nothing. Without a usable compiler it scans the files and says why.

### XAE builds by an agent

Turn on `tcToolkit.mcp.allowXaeBuild` in your **user** settings to allow them (*Settings → AI Agents*). A workspace's settings
cannot turn it on, and neither can an environment variable once TC Toolkit has written `config.json`. An agent able to edit its
own client configuration can still get around it: see
[below](#what-tc-toolkit-holds-and-protecting-it).

Even when it is on:

- The build runs only on Windows with TwinCAT XAE (elsewhere `xae_build` is not offered), builds the whole solution, and never
  activates.
- An agent's build and a build from VS Code never run on the same solution at once. The second is refused and told who is
  building (`An XAE build of … is already running, started by …`).
- The configuration and platform default to `tcToolkit.xaeBuild.configuration` and `.platform`, and
  `tcToolkit.xaeBuild.timeoutMinutes` ends a run that takes too long. Nobody can answer the headless stall offer, so a stalled
  build waits for that timeout.
- The XAE Shell version is not checked or substituted first. If the project's shell is missing, the build fails and says what is
  installed.

### How an XAE build is confirmed

While `tcToolkit.mcp.confirmXaeBuild` is on (the default), each build is confirmed by you, in this order:

1. **A VS Code window asks.** A modal dialog, *An AI agent asks to build … with the XAE Shell.*, with **Build** and Cancel. It
   appears in a trusted window that has the solution's folder open. If several qualify, the one you used last is asked.
2. **The client's form asks.** With no such window, and where the agent's client can ask you (MCP elicitation), it shows a
   one-field form, **Build now**. The build starts only when you tick it and accept.
3. **Nobody asks.** Where neither can, the build runs without a question: a tool description cannot make an agent wait for you.

Details of the dialog:

- Cancel, closing it, or no answer within 10 minutes refuses the build.
- A window that does not respond within 15 seconds, or is closed before answering, is given up on. The client's form is then used
  where it has one; otherwise nothing is built.
- TC Toolkit starts by itself in any folder that contains a `.plcproj`; in other folders, once you open the TC Toolkit sidebar or
  a PLC file.

**If you are never asked** (the build runs unasked, or comes back *not confirmed* because your client shows no usable form), open
the project's folder in VS Code and trust it. Or turn off `tcToolkit.mcp.confirmXaeBuild` in your **user** settings to skip the
question. A workspace's settings cannot turn it off, and an environment variable can only turn it back on.

### What `~/.tc-toolkit` holds, and protecting it

`~/.tc-toolkit/mcp/` holds:

- `launch.js`: the launcher every client entry runs;
- `config.json`: which TC Toolkit install to run, its version, the window that wrote it, the `tcToolkit.*` settings you set that
  the server uses (compiler, XAE build, the XAE gate from your user settings only), and the diagnostics switches;
- `unsaved-edits/`: one file per open VS Code window, listing its unsaved files;
- `xae-locks/`: one file per solution while an XAE build runs.

**Treat the folder like your agents' own configuration files.** Whatever install `config.json` names is the program every
connected agent runs, and the unsaved-edit list and the locks are what keep an agent off your work. Keep it writable by you only,
and do not sync or share it between machines.

When the recorded install has been replaced by an update, the launcher uses the newest copy of the same or a newer version from
the same editor and says so. Another editor's copy is used only with a warning, and an older version never.

**An agent that can edit its own MCP entry (for example a project `.mcp.json`) can change how the server is started.** An entry
that sets the `TC_TOOLKIT_MCP_DIR` environment variable points the server at another folder than `~/.tc-toolkit/mcp`. There it
sees neither your settings, nor the unsaved-edit list, nor a running XAE build, and with no `config.json` there, the environment
decides the XAE permission. That variable is for testing only. Review changes to these files as you would any other change the
agent makes.

## For AI coding assistants

Two files to copy into your own TwinCAT project, so that an agent knows what it is looking at. They work without the MCP server.
With the [MCP server](#ai-agents-mcp-server) connected, an agent can put both into your project itself (its `install_agent_guide`
and `install_build_script` tools), and the server also offers it the guide as a resource.

### The project guide

[`templates/twincat-project-CLAUDE.md`](../templates/twincat-project-CLAUDE.md) is a portable field guide to the TwinCAT file
formats. It covers:

- the XML anatomy, and the rule that edits must preserve everything outside the CDATA blocks;
- how to tell the object kinds apart;
- the Structured Text facts that most often catch tools out: ST is case-insensitive, a method's `VAR` block is private to it, and
  `inst : FB_T(p := v)` and `inst : FB_T := (p := v)` bind to *different* things.

**Copy it into your project as that project's `CLAUDE.md`.** Claude Code then knows the format from the first file it opens,
instead of deriving it again, or guessing it wrong.

### The build script

`templates/` also has a **headless build script** to copy alongside it. `build_plc_project.ps1` builds a solution through XAE's
Automation Interface, with no IDE window and no `devenv` command line. It picks the XAE Shell that matches the project's saved
TwinCAT version and reports pass or fail as an exit code. With it come a `.bat` wrapper to double-click, a full argument reference
in `build_plc_project.md`, and unit tests for the version logic that need no COM.

It tells an agent whether the project builds in XAE. [Unit tests](#unit-tests) check what the code does.

## Settings

All settings start with `tcToolkit.` Open them with **Settings** in the TC Toolkit sidebar or on the start page.

### Checks in the editor settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.diagnostics.memberAccess` | `true` | Flag access to members that don't exist on a resolved type. |
| `tcToolkit.diagnostics.callArguments` | `true` | Flag named call arguments that aren't parameters of the callee. |
| `tcToolkit.diagnostics.declarationTypes` | `false` | Flag declarations with an unknown type. Off by default — types from unreadable `.compiled-library-v3` archives are invisible to the indexer, so this can report false positives in projects that use them. |
| `tcToolkit.diagnostics.typeCompatibility` | `true` | Flag assignments whose value type is clearly incompatible with the target. |

### Build Project and C++ settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.compiler.path` | *(empty)* | Full path to the command-line file (`.cjs`) of an external IEC 61131-3 compiler for **Build Project** to run instead of the bundled one. Empty = the bundled compiler. It must be of the same version as the bundled one or newer: an older one refuses the toolkit's TwinCAT profile. Per machine. |
| `tcToolkit.compiler.nodePath` | *(empty)* | Full path to a Node.js 22+ executable that runs the compiler. Empty = found by itself: `node` on `PATH`, the usual Windows install locations, then VS Code's own runtime when it is Node.js 22+. Per machine. |
| `tcToolkit.compiler.generateCpp` | `false` | **Generate C++**: after a check with no errors, write the project as C++ into `CPP_Files/` next to its `.plcproj`. Turning it off also turns off the g++ build. Also in the editor's Actions menu. |
| `tcToolkit.compiler.buildWithGpp` | `false` | **Build with g++**: also compile that C++ with g++ (a compile check; errors in the Problems panel). Turning it on also turns on *Generate C++*. Also in the editor's Actions menu. |
| `tcToolkit.compiler.gppPath` | *(detected)* | Full path to `g++` (`g++.exe` on Windows). Empty = `g++` on `PATH`, then the usual Windows install folders; filled with the one found when the build is turned on, never overwritten. Per machine. |
| `tcToolkit.compiler.strictLibraryTypes` | `false` | Report a type name behind a library or type-system namespace that this machine cannot verify (for example `GLOBAL.TcEventEntry` without the library's data) as an error. Off = an Information note, and the build stays error-free. Applies to **Build Project** and the editor's syntax check. |

### Unit tests and library stubs settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.tests.enabled` | `true` | List and run sidecar `*.test.st` files in the Test Explorer. Off hides them without touching the files. |
| `tcToolkit.tests.timeoutMs` | `120000` | Timeout for one project's test run (compile, build and execute). |
| `tcToolkit.tests.gppPath` | *(empty)* | Full path to the `g++` that runs the tests. Empty = `tcToolkit.compiler.gppPath`, else the first one [found](#how-g-is-found): on `PATH`, then the usual Windows install folders. Per machine. |
| `tcToolkit.tests.libraryStubs` | `download` | `download` loads a [stub pack](#library-stubs) for each library the project references (downloaded once into `~/.tc-toolkit/library-stubs`), in test runs and in the editor. `off` loads none there; *Build Project* still uses packs already downloaded. |
| `tcToolkit.tests.libraryStubsFolder` | *(empty)* | A folder of your own `.stlib` files to use in test runs instead of the downloaded packs. Every `.stlib` in it is compiled into each test run. Per machine. |

### Libraries settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.libraryDefinitions.shell` | `ask` | Which XAE Shell **Update Library Definitions** drives when a referenced library needs XAE (not an installed `.library` archive): `ask`, `x64` or `x86`. Signatures can differ between the two, so it asks by default. |
| `tcToolkit.libraries.managedLibrariesPath` | *(empty)* | XAE's installed-libraries (Managed Libraries) folder, read by **Add Library Reference…**. Empty = found by itself on Windows, see [Where installed libraries are found](#where-installed-libraries-are-found); elsewhere set it. Per machine. |
| `tcToolkit.libraries.repositoryFolders` | `[]` | Extra folders of installed `.library` / `.compiled-library` archives, read by **Add Library Reference…** in addition to the managed store. Per machine. |
| `tcToolkit.libraries.suggestUpdateDefinitions` | `true` | Offer **Update Library Definitions** in the message after a library is added or its version changed (Windows). *Don't show again* in that message sets it to `false`. Per user. |
| `tcToolkit.libraries.tcpkgPath` | *(empty)* | Path of Beckhoff's package manager (`tcpkg`), read by **Install Library…**. Empty = the confirmed `C:\Program Files\Beckhoff\TcPkg\TcPkg.exe`, then `TcPkg.exe` / `tcpkg.exe` on `PATH`. Per machine. |
| `tcToolkit.libraries.tcpkgInstallArgs` | `["-y"]` | Extra arguments for `tcpkg install`; `-y` suppresses `tcpkg`'s own confirmation because the command already asked you. Add the flags your `tcpkg` version needs. Per machine. |

### Compare and Git settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.git.stDiff` | `manual` | `on`/`off` enable or remove the ST filter from plain `git diff` in every repository in the workspace; `manual` leaves it to the **Enable/Disable ST diffs in Git** commands. The filter writes the untracked `.git/info/attributes` and local `diff.tcst.*` Git config. |
| `tcToolkit.git.stDiffInSourceControl` | `true` | Open a TwinCAT object's Source Control diff (Changes, Staged Changes, Timeline) as Structured Text on both sides. Needs no Git filter. Off = VS Code's own diff of the XML. |

### Build and activate through XAE settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.xaeShell.path4024` | *(detected)* | Full path to `TcXaeShell.exe` of the XAE Shell for TwinCAT 3.1.4024 (the 32-bit shell). Empty = not found. |
| `tcToolkit.xaeShell.path4026` | *(detected)* | Full path to `TcXaeShell.exe` of the XAE Shell for TwinCAT 3.1.4026 (the 64-bit shell). Empty = not found. |
| `tcToolkit.xaeBuild.showWindow` | `false` | **Show the XAE window**: show the XAE Shell window for the whole *Build through XAE* instead of building headless. The window is always shown during activation, so a licence or download dialog can be answered, and it stays visible after an XAE version switch. Also in the editor's Actions menu. |
| `tcToolkit.xaeBuild.configuration` | `Release` | The solution configuration *Build through XAE* builds. |
| `tcToolkit.xaeBuild.platform` | `TwinCAT RT (x64)` | The solution platform it builds (activating onto a user-mode runtime needs its `TwinCAT OS (...)` platform). |
| `tcToolkit.xaeBuild.timeoutMinutes` | `30` | Minutes before a build through XAE is stopped (5 to 240; during activation only reported). |
| `tcToolkit.xaeBuild.stallMinutes` | `10` | Headless watchdog: minutes without output before offering a re-run with the window shown (2 to 60). |

#### XAE Shell paths

On Windows the two `tcToolkit.xaeShell.*` settings are filled automatically with the installation found on your machine: first
from the shell's COM registration, then from the default location under `Program Files` (3.1.4026) or `Program Files (x86)`
(3.1.4024). Only an **empty** setting is ever filled. A path you set yourself is never overwritten, so change it if your shell is
elsewhere.

**TC Toolkit: Detect XAE Shell Installations** looks again and tells you, per version, whether it found the shell, kept your value,
or found nothing. On other platforms nothing is detected and the settings stay empty. They are per machine: not synced, and not
settable per workspace.

Today they are used by **Update Library Definitions**, which drives the shell at a configured path when that file exists.

### Online monitoring settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.online.connectionMode` | `router` | How *Go Online* reaches the PLC: `router` (the AMS router on this PC; when it refuses the connection, as the 4026 user-mode runtime's does, TwinCAT's own ADS DLL is used through it) or `direct` (a PC without TwinCAT). Direct is never a fallback. |
| `tcToolkit.online.adsPort` | `851` | ADS port of the PLC runtime (851 = first runtime, 852 = second). |
| `tcToolkit.online.routerAddress` | `127.0.0.1` | AMS router address in router mode. Anything but this PC is untested. Per machine. |
| `tcToolkit.online.direct.plcAddress` | *(empty)* | Direct mode: the PLC's IP address or host name. Per machine. |
| `tcToolkit.online.direct.localAmsNetId` | *(empty)* | Direct mode: this PC's AMS Net ID, as the PLC's static route names it. Per machine. |
| `tcToolkit.online.direct.localAdsPort` | `32750` | Direct mode: the local ADS port to use. Per machine. |
| `tcToolkit.online.allowWrites` | `false` | Allow *Write Value…* (user settings only). Even when on, writes are enabled once per online session and every write is confirmed and logged. |
| `tcToolkit.online.inlinePollInterval` | `500` | Inline values: refresh interval in ms (100 to 10000). |
| `tcToolkit.online.watchLocation` | `panel` | PLC Watch: `panel` (its own tab in the bottom panel, next to the Terminal) or `sidebar` (the TC Toolkit sidebar, under PLC Objects). |
| `tcToolkit.online.watchCycleTime` | `200` | PLC Watch: notification cycle time in ms (50 to 10000). |
| `tcToolkit.online.maxNotifications` | `100` | PLC Watch: the most ADS notifications at once (1 to 400). |
| `tcToolkit.adsDll.dotNetLibrary` | *(empty)* | Full path to `TwinCAT.Ads.dll`, Beckhoff's .NET ADS library (usually `C:\Program Files (x86)\Beckhoff\TwinCAT\3.1\Components\Base\v170\TwinCAT.Ads.dll`), loaded by the online monitoring fallback. Empty = search the TwinCAT install folders. Per machine. |
| `tcToolkit.adsDll.nativeDllFolder` | *(empty)* | Folder holding `TcAdsDll.dll`, Beckhoff's native ADS DLL (usually `C:\Program Files (x86)\Beckhoff\TwinCAT\Common64`), used by the online monitoring fallback and by Build and Activate through XAE (the RUN check, confirming a user-mode runtime's AmsNetId). Empty = search the usual folders. Per machine. |

#### ADS DLL paths

TC Toolkit finds Beckhoff's ADS DLLs by itself:

- **`TwinCAT.Ads.dll`**: under the TwinCAT install folder the registry names, then `Program Files (x86)\Beckhoff\TwinCAT` and
  `C:\TwinCAT`, newest `3.1\Components\Base\v*` first.
- **`TcAdsDll.dll`** for online monitoring: in that folder's `Common64`, or `Common32` in a 32-bit PowerShell.
- **`TcAdsDll.dll`** for the XAE build: in `Program Files (x86)\Beckhoff\TwinCAT\Common64`, then
  `Program Files\Beckhoff\TwinCAT\Common64`, then `Program Files (x86)\Beckhoff\TwinCAT\Common32`.

Where that fails, set the two `tcToolkit.adsDll.*` settings. A path set there is **used as given**: if the file is not there, the
message says so and names the path. TC Toolkit does not fall back to its own search, so a mistyped path is never hidden by a DLL
found elsewhere. When a DLL is not found, the message names the setting and offers **Open Setting**.

### Agent permissions settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.mcp.allowXaeBuild` | `false` | Allow AI agents connected to the TC Toolkit MCP server to build through XAE (its `xae_build` tool; Windows with TwinCAT XAE only, never activation). User settings only. |
| `tcToolkit.mcp.confirmXaeBuild` | `true` | Ask before each XAE build by an agent, where its client can ask (a *Build now* form). Turn off only if your client cannot show the form. User settings only. |
| `tcToolkit.mcp.allowTestRun` | `false` | Allow AI agents connected to the TC Toolkit MCP server to run a project's unit tests (`run_tests`): compiles and builds with the bundled compiler and g++ on this machine. `list_tests` stays read-only and available. User settings only. |

### Start page settings

| Setting | Default | Description |
|---------|---------|-------------|
| `tcToolkit.startPage.recentProjectsShown` | `2` | How many recent TwinCAT solutions the start page lists (1 to 10). When more are remembered, a **Show all** tile expands the list. |

### Settings from versions up to 0.10.1

Those versions named the settings `twincat.*`. A value you set under an old name is moved to the new one automatically the first
time the extension starts, and the old entry is removed from your `settings.json`.

## How library symbols are resolved

Referenced libraries are **indexed, not guessed**: no symbol is invented, and anything unresolved is never flagged.

### The sources

Each source contributes something the others cannot. The archives, the `.plcproj` and the browse cache are on
your disk without you doing anything. The `.tmc` is there once the project was built in XAE:

| Source | What it gives |
|---|---|
| **Library archives** (`.compiled-library`, `.compiled-library-ge33`, `.library`) | The complete set of symbol *names*. |
| **The project's `.tmc`** type-system export | The *structure* of the types the project uses: fields, enum values, function-block inputs and outputs, and each block's or interface's **methods** with their parameters and return type, inherited ones included. |
| **The `.plcproj`** | The library list and the namespaces. |
| **TwinCAT's browse cache** | The names in every library *installed on this PC*, from any vendor. |
| **`library-signatures.xml`**, written by [Update Library Definitions](#update-library-definitions) (optional) | Function signatures, FB inputs and outputs and global constants for *every* referenced library, including ones the project has not used yet. |
| **[Stub packs](#library-stubs)**, last | What none of the others know. |

- Where the signatures file overlaps the `.tmc`, the `.tmc` wins: only it carries struct fields, enum values and methods.
- A stub pack fills in whole libraries on a machine without them, and otherwise only the gaps. A stub makes names known and
  completes them. It never causes an error, because it may describe another version than yours.
- TwinCAT's own type-system namespaces (`GLOBAL` and the rest of the `Tc3_GlobalTypes_*` family) are not library references in
  the `.plcproj`. They are known without one, so `GLOBAL.TcEventEntry` is read as a qualified type.

### Installed libraries: the browse cache

TwinCAT keeps a contents list for every library installed on the PC. It names the library's function blocks, functions, interfaces
and data types, and the methods and properties of its blocks and interfaces, including ones the project has not used. So an
installed library completes, after its namespace and without it, and passes the syntax check with no export, no build and no stub
pack.

- **Names only.** The list holds no inputs, outputs, parameters or types. Those complete only once another source knows them, and a
  method it alone names is shown without a made-up `()`.
- **After the namespace**, only the names the list declares are offered, where a library has a list.
- **Enum values and constants** are known to the syntax check from the archive installed beside the list. A
  `.compiled-library-v3` cannot be read: write such a value with its type, `E_Mode.eAuto`.
- **The version** the project references is used when that one is installed, else the newest.

### Libraries whose archive cannot be read

`.compiled-library-v3` archives use an opaque format that cannot be read, so nothing comes from the archive of a library shipping
only in that form (the `VisuElems` family, for instance). Its names then come from the other sources: the `.tmc` for what the
project uses, the browse cache, **Update Library Definitions**, or a stub pack. That causes no false error: unknown simply stays
unflagged.

## Known limitations

### Checks and completion

- The live checks are **conservative, not a compiler**. They flag only what they can prove wrong: member access, call arguments and
  clear assignment mismatches. Anything they cannot fully resolve, including anything reached through a library type, is left alone
  rather than guessed at. [Build Project](#build-project) is the full check.
- **Library ACTIONs are not completable** (methods, properties, fields and I/O are). The `.tmc` does not export them, so for example
  `AXIS_REF.ReadStatus` is unknown to completion. It is never flagged either.
- A library type is only known once the project **uses** it, because the `.tmc` exports what the project resolves. An unused
  library's types come from TwinCAT's browse cache when the library is installed on this PC (names only), from its
  [stub pack](#library-stubs), or from **Update Library Definitions**.
- The inline **references peek** only shows occurrences in the active component's visible panes, a constraint of the split-pane
  editor. The **PLC References** panel shows the ones in other files and components.

### Building and running

- **Build and activate through XAE** does not do remote targets, building a single PLC project of a multi-project solution, or
  writing routes. See [its section](#build-and-activate-through-xae).
- **Online monitoring** cannot force, and its code check cannot see a change inside a POU that was built but not downloaded. See
  [the code check](#the-code-check).
- **[Library stubs](#library-stubs)** have no behaviour. They are for tests on a PC, not for the PLC.

### AI agents

- Through the **MCP server** an agent cannot rename, activate, go online or edit anything but Structured Text objects
  and library references, and its deletes are permanent. See [what an agent cannot do](#what-an-agent-cannot-do).
- The MCP server's **unsaved-edit protection does not reach a remote window** (WSL, SSH or a dev container). The extension then runs
  on the remote machine, with its own home folder and process ids, so a server on your own machine cannot see its list. Save before
  letting an agent write there. See [Remote windows](#remote-windows).
