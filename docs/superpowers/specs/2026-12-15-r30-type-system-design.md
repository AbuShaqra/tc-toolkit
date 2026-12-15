# R30 — TwinCAT type-system integration: no false positives for type-system types

**Status:** accepted 2026-12-15 (user, roadmap card), designed the same day. Builds on R29 (the virtual
`GLOBAL` namespace), which lands first.

## Goal

A type TwinCAT resolves must never be reported as undefined by Compile Project or by the language
server's syntax check, whatever namespace it lives in and whatever the machine has installed. The
type system contains types and namespaces a `.plcproj` never references: the virtual
`Tc3_GlobalTypes_*` libraries, user data types entered in the Type System, and installed libraries.

The rule: **spend the evidence**. Verify against every local source first (B); when a name still
cannot be verified, report it as Information, not as an error (D); only claim a misspelling when a
complete namespace list on this machine proves it (C).

## Decisions

**User decision 2026-12-15: B + D + C.**

- **B — harvest what TwinCAT resolves locally** (below), on demand and through the content-guarded
  caches.
- **D — unverified is Information:** a qualified name still unverified after B is a Problems entry at
  severity Information with a remedy in its message; the build's error count stays 0. New setting
  `tcToolkit.compiler.strictLibraryTypes` (default `false`) makes it an error again. The language
  server follows the same policy.
- **C — known-head gate:** D's note applies only when the qualifier's head is a namespace known on this
  machine. A head that a complete namespace list proves unknown stays an error.
- **What counts as complete evidence (amended after the R30 review, 2026-12-15):** a signature dump or
  a fully-read installed store. A `.tmc` supplies names and namespaces but is **not** complete
  evidence — it is a build-time export of the types the project used then, so a type added after the
  last XAE build would otherwise become a false error. Without complete evidence, an unknown head is
  Information, never an error.
- **No-XAE rule (user question 2026-12-15): absence of evidence is not evidence of absence.** The
  same rule applies to a qualified **expression** (`Nonsense.x`, `Nonsense.F(...)`): with no complete
  evidence the head is Information, not an undeclared error.

## B — the sources

Ordered by reliability; all are local, read-only, and cached by `(path, size, mtime)`.

1. **The project's `.tmc`** (TwinCAT's type-system export; already parsed by
   `src/libraryDecls.js` `parseTmcDeclarations` and `src/lsp/libsymbols.js` `indexTypeSystem`).
   - Add **every** top-level `<DataType>` name to `knownNames`, including the unnamespaced ones that
     are skipped today ("the project's sources declare those"). A type-system-only type has no
     `.TcDUT`, so skipping it is a false positive waiting to happen.
   - Add every `Namespace` attribute (`<Name>`, `<Type>`, `<ExtendsType>`) to the namespace sets.
   - Declare an unnamespaced type only when it is referenced **and** the project's sources do not
     declare it (`userNames`), never resurrect a type the sources own. `knownNames` alone is safe and
     fixes the flagging.
2. **The virtual `Tc3_GlobalTypes_*` family.** Derive namespaces from the library titles:
   `Tc3_GlobalTypes_Global` → `GLOBAL`; `Tc3_GlobalTypes_<X>` → `<X>` (`MC`, `IO`, `VN`, `Safety`,
   `TcLine`, `BACnet`, `AX5000`, …). Sources: the signature dump, the installed stores, the vendored
   archives, and the stub index (below). `GLOBAL` stays built in (R29) as the fallback.
3. **Installed and stub libraries.**
   - Installed stores: reuse R25's discovery (`src/core/libraryReferences.js`) for the
     namespace/title list only; do not read every archive's contents up front.
   - Stub packs: read only packs already in the cache (`src/core/stubPacks.js`,
     `defaultCacheDir()`); never download during a check. Use the pack manifest's `namespace` /
     `stNamespace` and its symbol names. Build Project uses **names and namespaces only** here — never
     declarations — so the "a stub may omit a pin" objection does not apply. The language server keeps
     using full packs as it does today.
   - The public stub index should also carry the virtual `Tc3_GlobalTypes_*` namespaces (or packs), so a
     machine without XAE knows them. That is a change in the stubs repository, tracked there.

Register on demand and through the existing caches. Do not repeat the 78 s mistake
(DEVELOPMENT.md "Indexing cost"): no `Object.keys()`-per-identifier work, no registering every
archive's symbols up front.

## Where it lands

| Layer | File | Change |
|---|---|---|
| compile names/namespaces | `src/libraryDecls.js` `gatherLibraryKnowledge` | merge B's namespaces into `namespaces`/`virtualNamespaces`, B's names into `knownNames` |
| LSP registry | `src/lsp/libraries.js`, `src/lsp/libsymbols.js` | add B's namespaces to the per-project registry (not to `getLibraryNamespaces`, which feeds completion) |
| compile diagnostics | `src/compileCheck.js` (runCheck) + `src/libraryDecls.js` | a `reclassify` step beside `libraryFilter.select` |
| Problems/UI | `src/commands/compileCommands.js` | Information severity already renders; add the note to the run summary |
| setting | `package.json`, `src/libraryDecls.js`/callers | `tcToolkit.compiler.strictLibraryTypes` |
| LSP diagnostics | `src/lsp/features/diagnostics.js` | same policy for a namespace-qualified type in a declaration type position |

### The reclassify step (compile)

`prepareLibraryCheck` already records each stripped qualifier in `stripQualifiers().uses`
(`{namespace, name}`). Build:

- `unverified`: lower-cased tail → `{name, namespace}` for a stripped use whose tail is **not** in
  `knownNames`.
- `headKnown`: whether `namespace` is in the known namespace set (declared or virtual).
- `evidenceComplete`: true when a signature dump, an installed store or a `.tmc` supplied the namespace
  list; false when only the built-ins did.

`createLibraryFilter` (extended by R29) drops a qualified diagnostic when the tail is known. For a
kept diagnostic whose message names an `unverified` tail:

- head known, or `evidenceComplete === false` → severity `information`; append
  `— the type could not be verified here; add the library's stub pack or run Update Library Definitions on a machine with TwinCAT`.
- head unknown **and** `evidenceComplete === true` → leave the error (C).

`strictLibraryTypes` on → leave every error. Information entries do not count as errors or warnings.

The language server runs the same three-way decision on a type name in a declaration type position
(`GLOBAL.X`), keeping the existing behaviour for expression chains (`unknownVar.x` still reports when
complete evidence proves the head wrong). The declaration type matcher must accept an initializer
(`x : Ns.T := 5;`) and combined/repeated `POINTER TO` / `REFERENCE TO` / `ARRAY … OF` modifiers, and
place the diagnostic on the namespace **head**, not the modifier keyword.

## Risks and non-goals

- **Hidden typos:** by design, a qualified name the machine cannot verify is not an error. C narrows
  it to names that can be proven wrong; the trade-off is the user's decision (2026-12-15).
- **Performance:** the installed-store walk and the `.tmc` harvest are cached by `(path, size, mtime)`;
  measure `gatherLibraryKnowledge` on the real 8-project workspace before and after (the R25 spec's
  numbers are the comparison).
- **Stale `.tmc`:** names only, never a declaration, unless the project's sources do not own the name.
- **Carried from R29's recheck (nit):** `bareLibraryName` should also refuse a head the project names
  (`userNames`), symmetric with the stripper. Contrived today (a user type named `GLOBAL`), but the
  rework touches the same function.
- **Non-goals:** resolving TwinCAT library *code* (bodies), fetching libraries during a check, direct
  XAE/COM access at check time, and wiring stub declarations into Build Project.

## Tests

- **Unit** (`test/test_library_decls.js`): `.tmc` with an unnamespaced type-system-only type is known
  and referenced; `Tc3_GlobalTypes_MC` yields namespace `MC`; an unverified known head is Information,
  the same in strict is an error, a nonsense head with evidence is an error, a nonsense head without
  evidence is Information.
- **Real compiler** (`test/test_compile_real.js`): a synthetic type-system fixture with a known type
  (0 errors), an unknown tail behind a known head (0 errors + 1 Information), strict (error), nonsense
  head (error); a no-XAE fixture (no `.tmc`, no dump, no `_Libraries`) where nothing is red.
- **LSP** (`test/test_lsp_features.js` or a dedicated harness): `GLOBAL.UnknownType` is Information, a
  nonsense head is still undeclared, and the sample stays at zero diagnostics in every mode.
- `REQUIRE_FULL_SUITE=1 npm test` stays FULL; `sample/` stays at a 0 baseline (never raise it).
