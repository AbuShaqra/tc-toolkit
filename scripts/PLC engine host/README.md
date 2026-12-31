# PLC engine host (experimental, developer only)

Checks a PLC project with the compiler of the TwinCAT installed on the PC, without Visual Studio or the XAE Shell.
It loads Beckhoff's PLC engine into a small program of its own; nothing of the engine is copied, changed or
decompiled, and nothing of it is in this repository.

**It is not part of the extension and is not shipped.** The engine's interfaces are public but not documented for this
use, and any TwinCAT update can change them. Whether a product may host the engine is Beckhoff's to say. Until that is
answered this stays a developer tool.

## Use

Needs TwinCAT 3.1.4026 XAE, a C# compiler (XAE Shell 64 or Visual Studio), the .NET Framework 4.7.2 reference
assemblies, and Node.js.

```bash
pwsh "scripts/PLC engine host/build.ps1"                              # into bin/, git-ignored
node "scripts/PLC engine host/check.js" path/to/Project.plcproj        # all objects
node "scripts/PLC engine host/check.js" path/to/Project.plcproj --used # what the tasks reach
node "scripts/PLC engine host/selftest.js"                             # on copies of the committed sample
```

"All objects" is XAE's *Check all objects*. `--used` compiles what a build compiles. `--json` prints the whole result,
`--log` the host's log. Nothing is written in the project's folder. The engine keeps its own cache under
`%ProgramData%\Beckhoff\TwinCAT\PlcEngineering`, and temporary files there (`Temporary Files`) that a later start
removes when no other engine is running; small `appp…` files can stay in `%TEMP%`.

| Exit code | Meaning |
|---|---|
| 0 | No errors, and everything but the visualizations was loaded |
| 1 | Errors in the project, or in what its tasks call |
| 2 | Incomplete: something was not loaded or not checked (`NOT LOADED` says what), a library has errors, or the compile did not finish |
| 3 | No result: wrong use, or the host failed |
| 4 | The project is protected |

The first start after a TwinCAT update builds the engine's plug-in cache and takes about half a minute; later ones
take a few seconds.

## How it works

1. `src/Program.cs` finds the newest `Build_4026.*` engine and resolves its assemblies from the installation.
2. `src/ProjectCheck.cs` starts the engine with the TwinCAT profile, makes an in-memory project with the x64 TwinCAT
   device, and adds what the `.plcproj` lists, read with the engine's own file reader.
3. `src/GlobalTypes.cs` adds TwinCAT's built-in types. They come from Beckhoff's stand-alone system manager
   (`src/TypeSystem/`), which is used for nothing else. The event classes come from the `.tsproj`.
4. `src/Tasks.cs` generates what a task gives the compiler: `TwinCAT_SystemInfoVarList` and a program that calls the
   task's programs. The list goes into the engine's temporary library of global types, in memory, because that is what
   every library can see.
5. `check.js` works out the compiler defines with the extension's own `src/compilerDefines.js`.

## The boundary

With an open TwinCAT project the engine asks its host whether the user may view or change an object: TwinCAT's software
protection. This host has no user database and no keys, so it cannot answer that. Therefore:

- It registers no open project, and `NoRights` answers every question about a right with "no". **Never make it answer
  "yes"**, and do not give the engine a stand-in for the open project to get past a check.
- An encrypted project or object is refused. Signatures are not verified: signed content that is readable is checked
  like any other.
- TwinCAT's PLC object looks for the open project twice in every run and fails, once when the application is added and
  once when it declares its own objects. Both are expected and only logged. Any other error or warning box of the engine
  makes the result incomplete.
- What needs the open project stays out: visualizations (`.TcVIS`, `.TcVMO`), the engine's own task object, and any
  build output.

## Limits

- It checks code and builds nothing. The device is always the x64 one, whatever the project's target.
- Only the project's own library references are checked for being installed. A library that lacks one of *its* libraries
  is reported only when that gives an error.
- Visualizations are left out, so XAE reports errors in them that this does not.
- Task settings (priority, cycle time) are not checked.
- The engine stops at 500 errors and about 100 warnings, so a project with more can differ from XAE in the last ones.
- It knows a finished compile by the engine's English text; in another language every result would be incomplete.
- `Condition`s and compiler defines are read for `Debug|TwinCAT RT (x64)`, as in *Build Project*.
- Tried with TwinCAT 3.1.4026.29 only. A project saved with 3.1.4024 is checked with the 4026 compiler.

## What it was compared with

`selftest.js` pins the messages a 3.1.4026.29 XAE build gives for the same planted code. The public
[Dynamic Collections](https://github.com/fisothemes/TwinCAT-Dynamic-Collections) library and its test project gave the
same errors and warnings as XAE's *Check all objects* (1 error and 4 warnings, 0 errors and 17 warnings).
