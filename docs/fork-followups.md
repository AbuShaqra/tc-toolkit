# Fork follow-ups: open points, in order

The open findings in the STruC++ fork (`AbuShaqra/STruCpp`, branch `development`) that the toolkit bundles.
Audited 2026-12-24: every point of this document and of the fork's HANDOFF.md was run again. Of 697 points 411
were fixed, 16 duplicates, 56 are decisions, 48 could not be run here, and 166 are open (153 items below).

The finished sections "S13" to "S22" were removed; read them with
`git show 6744ceb:docs/fork-followups.md`.

**Order:** work from the top. Group 1 gives wrong values, crashes or races; group 2 passes the check and then fails
in g++; 3 refuses correct code; 4 accepts wrong code; 5 is wording, speed and housekeeping. A package (1A, 1B, ...)
is one branch and one pull request. Delete an item when its fix is merged; add a new finding to the group it belongs
to. The numbers are for reference only.

**Before a fix:** a form that is refused today gets a dialect switch only when IEC 61131-3 Edition 3 does not allow
it. Behaviour that depends on TwinCAT is measured in XAE first.

## Open points

### 1A — Constant blocks and calls

1. A call through a VAR_IN_OUT member of a CONSTANT FB is no longer refused: it is accepted and crashes (the non-constant form is refused "bound in the call, not accessed through the instance").
   Program: VAR CONSTANT kb : K; kb.bio();
   Today: accepted, exit 3221226505 (access violation)
2. EN FALSE still runs the index of an FB VAR_IN_OUT binding (side effect happens).
   Program: `f(EN := FALSE, io := q[Cnt()]^)`
   Today: Cnt() ran: counter 1
3. Two in/outs on one variable, one by reference and one by copy, do not see each other's writes.
   Program: F(x := v, y := v), x : EA, y : EB; x := A1 then read y
   Today: y reads 0, TwinCAT aliasing would give 1; warning only says "passed by copy-in / copy-out"
4. Indices of an element of a shared CONFIGURATION global given to a VAR_IN_OUT run right to left (F139 exception).
   Program: F(v := g[Nx(k), Nx(k)])
   Today: writes g[2,1], not g[1,2] (-O0 and -O2)
5. Calling a program instance declared VAR CONSTANT is accepted and fails g++.
   Program: `VAR CONSTANT kq : Q; END_VAR kq(a := 1);`
   Today: g++ "no match for 'operator='" on const IEC_INT
6. REF_TO T into a POINTER TO T VAR_IN_OUT warns "copy-in/copy-out" then fails g++.
   Program: Fn(p := x : REF_TO INT)
   Today: g++ "no match for 'operator=' (IEC_Ptr<short int> and IEC_REF_TO<short int>)"
7. Same for a library FUNCTION's pointer VAR_IN_OUT given REF_TO (LWORD runs right).
   Program: lib Fn(p := x : REF_TO INT)
   Today: same g++ error
8. Library-declared pointee types of pointer VAR_IN_OUTs are not checked.
   Program: POINTER TO DINT into lib POINTER TO S
   Today: accepted, g++ "cannot bind non-const lvalue reference of type IEC_Ptr<strucpp::S>&"
9. (Found while checking) a STRING variable bound to a library VAR_IN_OUT INT passes with a copy warning, then g++ fails.
   Program: FUNCTION LFN VAR_INPUT myPar : INT; VAR_IN_OUT myIo : INT; x := LFN(1, y) with y:STRING
   Today: g++ "no match for 'operator=' (IEC_INT and IECStringVar<80>)"
10. A FUNCTION STRING(254) VAR_OUTPUT captured into a STRING(80) variable or element fails g++.
   Program: FUNCTION SO VAR_OUTPUT a : STRING(254); o2 := SO(a => s3) (s3 : STRING)
   Today: g++ "cannot bind non-const lvalue reference of type 'IECStringVar<254>&' to an rvalue" (STRING output works)
11. Library FUNCTION call whose second positional argument takes the output slot, ANY input left unbound, fails g++.
   Program: library LH(a; VAR_OUTPUT o; v : ANY_INT), call LH(1, x)
   Today: source builds (1); library: "'IEC_ANY_INT' was not declared in this scope"
12. VAR_TEMP REFERENCE TO initialised from p^ is also evaluated in the constructor, when p is still NULL: fault at start-up.
   Program: FB VAR_INPUT p:POINTER TO INT; VAR_TEMP s : REFERENCE TO INT REF= p^; called with o(p:=ADR(i))
   Today: g++ ok; "Null pointer dereference in F, line 1" from F::F()

### 1B — Locks of REFERENCE TO members (threaded)

13. an access through a REFERENCE TO member is lock-aware only if that POU itself does a REF=; when another PROGRAM binds it, the access takes no target lock and re-reads the binding (race).
   Program: Main: gs.arr[0].r2 := gs.arr[0].r2 + 1; Flip PROGRAM rebinds r2 to g/g2; two threads, 200000 runs
   Today: g+g2 = 222593, 258361, 216131 (with a dead REF= added to Main: exactly 200000)
14. With a call in the prefix index, each use of a member reference reads its binding on its own (race under rebinding).
   Program: gs.arr[F()].r2 := gs.arr[F()].r2 + 1, other task rebinding, threaded
   Today: g+g2 = 208364, 214569, 197752 for 200000 (literal index: exactly 200000)

### 1C — Initial values and defaults

15. A rank-4 array with a partial initializer is not padded with the element type default.
   Program: `ARRAY[0..1,0..1,0..1,0..1] OF D := [1]` (D = 7)
   Today: a[0,0,0,1] and a[1,1,1,1] read 0, not 7
16. Array-of-array-of-STRUCT partial row list in a test VAR block fails g++.
   Program: `a : ARRAY[0..1] OF ARRAY[0..1] OF S := [[(w := 1)]];` in TEST
   Today: g++ "class IEC_ARRAY_1D<S,...> has no member named 'W'"
17. A library STRUCT or FB initializer's partial array field is not padded with the type default.
   Program: `h : H := (f := [4])` (library H, D = 7)
   Today: h.f[1] reads 0, not 7 (STRUCT and FB)
18. A library alias default that is a function call is dropped (local TYPE works).
   Program: library TYPE TA : INT := KF() (KF returns 4); consumer x : TA
   Today: x = 0, no diagnostic
19. A repeat count written as a constant ([N(7)]) is taken as a call and fails g++ (recorded as refused).
   Program: CONSTANT N := 3; x : ARRAY[0..2] OF INT := [N(7)]
   Today: g++ "no match for call to '(const strucpp::IEC_INT ...) (int)'" (undeclared N: "Undeclared function 'N'")
20. Initial ADR of a reference member in a file-level VAR_GLOBAL aborts at construction (compiler warns that it will).
   Program: `VAR_GLOBAL s : S; p : POINTER TO INT := ADR(s.rr); END_VAR`
   Today: exit 3221226505
21. A struct initializer element (x := i) does not bind a REFERENCE TO member, unlike a declaration.
   Program: s : S := (x := i)
   Today: "use REF(x)" (that form gives 4)
22. STRUCT field defaults cannot bind a REFERENCE TO.
   Program: x : REFERENCE TO INT := REF(g)
   Today: "REFERENCE TO initializers are not supported in a STRUCT"
23. A STRUCT field of a global-reading alias TYPE is refused (program and library alike).
   Program: `TI : INT := lg.q; H : STRUCT f : TI; END_STRUCT`
   Today: "The default of STRUCT field 'H.f' must be a constant expression: 'lg.q' is a global variable, not a constant"

### 1D — Array bounds and constants

24. A literal ARRAY bound past 2^53 is rounded to a double: wrong size, valid index faults.
   Program: `ARRAY[9007199254740995..9007199254740997]`, `a[9007199254740997]`
   Today: runtime abort; `..993..995` reports UPPER-LOWER = 4, not 2
25. A CONFIGURATION constant in an ARRAY bound uses the rounded double.
   Program: `ARRAY[C - 9007199254740992..2]`, C := 9007199254740993
   Today: emits `Array1D<IEC_INT, 0, 2>` (should be 1..2)
26. compileStlib drops a constant past 2^53 from the manifest, so it cannot be used in a bound (reading its value works).
   Program: library `K53 : LINT := 9007199254740993`; `ARRAY[K53 - 9007199254740992..2]`
   Today: "'K53' is a library constant, which carries no value here"
27. A library base's VAR_INPUT CONSTANT is not a constant in a derived FB's array bound; a same-named global is used instead (warned).
   Program: lib B VAR_INPUT CONSTANT ic:=2; GVL CONSTANT ic:=9; D EXTENDS B, a : ARRAY[0..ic]
   Today: UPPER_BOUND = 9 (source base gives 2); without the global: "'ic' is not a constant"
28. Elements of a library's constant ARRAY or STRUCT cannot be used in a bound.
   Program: ARRAY[0..KA[1]], ARRAY[0..KS.m]
   Today: "'KA' is a library constant, which carries no value here"
29. STRING(K+1) and ARRAY[0..K] take the global constant although a local variable K hides it.
   Program: local K := 1, global K = 5
   Today: = 7 5, with a warning "the constant's value is used"
30. SEL chosen by a library BOOL constant is not folded in a bound (F190).
   Program: ARRAY[0..SEL(KB, 1, 2)]
   Today: "'SEL(...)' is not a constant"
31. A constant two libraries declare, used as STRING length or ARRAY bound, is refused instead of warning and taking the first.
   Program: STRING(CN); ARRAY[0..CN]
   Today: "'CN' is declared by more than one library, so it carries no value here"
32. ROL in an enum value is refused (SHL works).
   Program: TYPE E : (e0 := ROL(1,20)+0, e1)
   Today: "The value of 'e0' ... must be a constant expression: 'ROL' is not a C++ constant"
33. SIZEOF of a FUNCTION_BLOCK in a bound is refused.
   Program: ARRAY[1..SIZEOF(FB)]
   Today: "the size of SIZEOF(FB) is not known here"

### 1E — Names a variable, an enumeration value and a type share

34. The expected-type rule ignores library ARRAY/STRUCT types: a name that is both variable and enumerator takes the variable (warned), unlike the same types in source.
   Program: lib TA : ARRAY[0..1] OF TE; E2 : INT := 0; a : TA := [E2,E2]
   Today: 0 (source-declared ARRAY gives 1); STRUCT field same
35. A bare name that is both a library variable and its enumeration value silently reads the enumeration value.
   Program: LE (va, vb); VAR_GLOBAL vb : INT := 9; x := vb
   Today: = 1, no message
36. An inline enumeration initial value picks another enumeration's value, or the variable, when a same-named variable exists.
   Program: TYPE T : (A0, A1, Red); Red : INT := 5; e : (Red, Blue) := Red; TO_INT(e) (want 0)
   Today: 2 (casts T#Red; the warning says "means the variable"); without type T: 5 and no warning. Without the variable: 0
37. A library enumeration's value as initial value beside a same-named variable is refused (source enum works).
   Program: library E : (A, B); PROGRAM b : BOOL; e1 : E := B (also FB member, ARRAY, STRUCT inits)
   Today: "Cannot assign BOOL to E"
38. A PROPERTY named like an enumeration TYPE hides `E.Member` in codegen.
   Program: `PROPERTY E : E` and `M := E.m1`
   Today: g++ "IEC_ENUM_Var<E> has no member named 'M1'"
39. ADR/REF of a library global named like another library's enum member does not pull the global in.
   Program: `p := ADR(Foo)` (lib EA enum member Foo, lib EB global Foo)
   Today: g++ "'FOO' was not declared in this scope"
40. A CONFIGURATION VAR_GLOBAL named like a library TYPE breaks the C++ (qualified `ET.Foo` works).
   Program: `s : Foo;` plus `VAR_GLOBAL Foo : INT`
   Today: g++ "'FOO' does not name a type"
41. With a user enum member of the name, library load order decides whether the type resolves.
   Program: user `(Foo, Zed)`, libs [enum member Foo, type Foo] vs reversed
   Today: first order "Undefined type 'Foo'", second runs
42. SEL inputs that are both enum value and library global are not settled by the expected type.
   Program: b := SEL(TRUE,GS,GF) = GF
   Today: "'GS' is both a value of enumeration E and a library global; write E#GS"
43. EXTENDS a library STRUCT named ABS fails g++.
   Program: TYPE S EXTENDS ABS : STRUCT m : INT;
   Today: "cannot resolve overloaded function 'ABS'"
44. A qualified library call of a standard-named FUNCTION (recorded as "stays refused") is accepted in the TwinCAT set and silently runs the standard function.
   Program: library LADD with ADD returning 9, LIMIT returning 9; x := LADD.ADD(1,2); x := ladd.LIMIT(1,2,3)
   Today: 3 and 2 (LADD.Foo() reaches the library; default mode asks for library_namespaces)
45. OR(EA.A, EB.B) is refused where EA.A OR EB.B is taken.
   Program: r := OR(EA.A1, EB.B2)
   Today: "Operator 'OR' cannot be applied to the enumeration EA; convert it first"

### 1F — Test files

46. In a test, ASSERT_EQ(d, Aa) takes the inline enumeration's value (F235).
   Program: d := E.Aa; ASSERT_EQ(d, Aa)
   Today: "d expected 0, got 1"
47. Same for MOCK_FUNCTION F RETURNS Aa.
   Today: TO_INT(d) is 0, not 1 (conversion warning)
48. Same for SEL(FALSE, Aa, Cc) in a test.
   Program: d := SEL(..)
   Today: TO_INT(d) is 0, not 1, no warning
49. Same for a PROPERTY store in a test.
   Program: f.P := Aa
   Today: f.P is 0, not 1 (conversion warning)
50. Same where a library declares the enumeration.
   Program: d : LE; d := Aa
   Today: TO_INT(d) is 0, not 1 (conversion warning)
51. A test file cannot pass any value to a __SYSTEM.AnyType input (ANY inputs of FUNCTIONs and FBs, source or library, do work).
   Program: ASSERT_EQ(FS(x), 2) with a : __SYSTEM.AnyType
   Today: "Passing a value to the input 'a' of type __SYSTEM.AnyType is not supported in a test file yet"
52. A test file does not lower NS.X unless the sources write it.
   Program: ASSERT of LB.F_X() only in the test
   Today: "a test file can name it only where the program's sources write 'LB.F_X' too"
53. A test file alone cannot name a clash-renamed library declaration (now a clear message, not "undeclared").
   Program: sources silent; test `ASSERT_EQ(lb.Foo(), 2)`, two libs declaring Foo, TwinCAT profile
   Today: "'lb.Foo' names a declaration of library lb beside another 'Foo': a test file can name it only where the program's sources write 'lb.Foo' too"
54. ADVANCE_TIME(TRUE) in a test is accepted.
   Program: TEST ADVANCE_TIME(TRUE)
   Today: test passes, no diagnostic (ADVANCE_TIME of an enum is refused)

### 1G — FB_init and FB_exit

55. Library FB_init ordering does not follow reads made through code an initial value calls.
   Program: library FUNCTION Rd := lg.v (lg has FB_init v := 7); VAR_GLOBAL g : INT := Rd()
   Today: 0, no diagnostic (direct lg.v is refused)
56. With fb_init off no FB_init runs, library ones included, without a warning.
   Program: library Q with FB_init v := 7; feature -fb_init
   Today: q.v = 0, no warning
57. __DELETE does not run FB_exit (decided feature, not built); the compiler warns.
   Program: FB_exit adds 10 to a global; __NEW, __DELETE
   Today: counter stays 1; "FB_exit of 'L' is never called"
58. With fb_init off in the program, a library FB_init silently does not run.
   Program: lib built with fb_init, program without
   Today: 0 instead of 7, no warning
59. An FB instance held only in a FUNCTION local is not checked by the FB_init order check.
   Program: global g := Get(); Get's local a : W whose FB_init reads h (created later)
   Today: g = 0, no diagnostic (h.v becomes 7)
60. A CONFIGURATION global initial value reading what a PROGRAM member's FB_init stores through a variable index is silently stale.
   Program: k : INT := arr[1]; member FB_init arr[Ix()] := 7
   Today: k = 0, arr[1] = 7, no warning (literal index warns)

### 1H — TwinCAT number rules (measure with a TwinCAT probe first)

61. ABS of an unsigned difference gives its absolute value; TwinCAT gives -200.
   Program: UINT 100 - UINT 300 in ABS
   Today: = 200
62. CASE NOT e OF -8 of an enumeration matches; not in TwinCAT.
   Program: SINT enumeration, e := e7
   Today: = 1 (TwinCAT takes ELSE)
63. MAX/MIN of DINT and UDINT do not compare signed as TwinCAT does (now unsigned, with a warning; GT by value).
   Program: d := -1; ud := 1; MAX(d, ud)
   Today: MAX = 4294967295, MIN = 1; warning "MAX compares UDINT and DINT as unsigned"
64. CTU CV and PV are INT here, WORD in TwinCAT; a WORD preset above 32767 goes negative with no warning.
   Program: c(CU := TRUE, PV := w) with w : WORD := 40000; r := c.PV
   Today: -25536, no warning

### 2A — Checks missing on references, pointers and library types

65. `REF()` assigned to a REFERENCE TO ARRAY target fails g++.
   Program: `rp : REFERENCE TO ARRAY[0..1] OF INT; rp := REF(a);`
   Today: g++ "no match for 'operator='"
66. A library subrange target is not judged against an unrelated type.
   Program: library `LR : INT(0..5)`; `REF_TO LR = REF_TO DINT`
   Today: g++ "no match for 'operator=='"
67. A library STRUCT/FB member declared as inline 2-D ARRAY gets no subscript-rank check.
   Program: lib S.a : ARRAY[0..1,0..1]; r := s.a[1]
   Today: g++ "no matching function ... IEC_ARRAY_2D" (iec_fault.hpp)
68. POINTER TO an ARRAY with a VLA element type is not refused.
   Program: p : POINTER TO ARRAY[0..1] OF TV; r := p^[0][0]
   Today: g++ "'class strucpp::IECVar<short int>' has no member named 'at'"
69. Plain aliases are non-exact: REF_TO DINT := REF(alias of INT) accepted.
   Program: p : REF_TO DINT; p := REF(a : AI)
   Today: g++ "no match for 'operator=' (IEC_REF_TO<int> and IEC_REF_TO<short int>)"
70. A global REF_TO initial value that is a FUNCTION call is not checked to return a reference.
   Program: p : REF_TO INT := Get() returning INT
   Today: g++ "conversion from IEC_INT to non-scalar type IEC_REF_TO<short int>"
71. A library STRUCT's ARRAY field indexed with too many indices is not checked (found while probing).
   Program: r[0] := s.MyField[0,1] with s of a library STRUCT
   Today: g++ error in iec_array.hpp
72. Comparing a REF_TO ARRAY OF INT with REF of an ARRAY of subrange elements fails g++.
   Program: pb = REF(a) with a : ARRAY[0..1] OF SRg, pb : REF_TO ARRAY[0..1] OF INT
   Today: "no match for 'operator=='"
73. ADR of an interface property is accepted and fails g++.
   Program: p := ADR(itf.kf)
   Today: "taking address of rvalue"
74. SEL, MUX and LIMIT of STRINGs into an LREAL pass the check.
   Program: x:LREAL; x := SEL(b,s,t) / MUX(0,s,t) / LIMIT(s,s,t)
   Today: g++ "no match for 'operator=' (IEC_LREAL and IECStringVar<80>)"
75. TYPE A : POINTER TO A gets no ST error.
   Program: x : A
   Today: "'A' was not declared in this scope"
76. A UNION with a POINTER TO itself fails g++.
   Program: TYPE U : UNION p : POINTER TO U; n : LWORD;
   Today: "'U' was not declared in this scope"
77. A named ARRAY[*] type as a VAR_IN_OUT fails g++, in source and from a library (inline ARRAY[*] works).
   Program: TYPE AS_ : ARRAY[*] OF INT; FUNCTION Sm VAR_IN_OUT a : AS_ := a[0]+a[1]
   Today: "'class strucpp::IECVar<short int>' has no member named 'at'"

### 2B — Library METHODs for an INTERFACE, and CASE labels

78. A library METHOD inherited for an INTERFACE is not compared: other parameter type, parameter count or result type passes, then g++ fails (F37).
   Program: D EXTENDS LBase IMPLEMENTS I
   Today: g++ "no matching function for call to ...IEC_INT(IECStringVar<80>&)" / "...D::M(IEC_DINT&, IEC_DINT&)" / "could not convert"
79. Same, with only the parameter name different: accepted silently.
   Program: interface input zz, library METHOD input a
   Today: = 1, no message
80. Two CASE labels with one enumeration value only warn, then g++ fails.
   Program: CASE i OF EC.c1: ..; EC.c1: ..
   Today: warning "CASE label C1 overlaps an earlier label", then g++ "error: duplicate case value" (same in a --test file)
81. Inherited METHOD with more parameters or outputs than the INTERFACE is refused; TwinCAT accepts it.
   Program: B.M(a, b := 1) / extra VAR_OUTPUT; D EXTENDS B IMPLEMENTS I
   Today: "does not match interface 'I': it has 2 parameter(s), the interface 1"

### 3 — Correct code that is refused

82. A very long expression overflows the compiler's stack.
   Program: y := k AND k AND ... (8000 terms)
   Today: 1500 and 4000 build quickly; 8000: "AST building failed: Maximum call stack size exceeded"
83. S17 D: an array literal into VAR_INPUT ARRAY[*] is refused.
   Program: Fx([7,8])
   Today: "it cannot take an array literal; store it in an array variable first"
84. VAR_IN_OUT REFERENCE TO ARRAY is refused, inline and through an alias.
   Program: VAR_IN_OUT a : RA (RA : REFERENCE TO ARRAY[0..1] OF INT)
   Today: "A VAR_IN_OUT cannot be a REFERENCE TO ARRAY ... declare it VAR_IN_OUT ARRAY[..] OF"
85. FOR over a POINTER TO alias is refused while the inline POINTER TO form runs.
   Program: TYPE PINT : POINTER TO INT; FOR q := ADR(a[0]) TO e (q,e : PINT)
   Today: "FOR control variable 'q' must be an integer type, got PINT"
86. A syntax error in a block no PROGRAM reaches stays an error (TwinCAT skips the block).
   Program: FUNCTION_BLOCK Unused .. x := ;
   Today: "Expected `Semicolon`, found `END_VAR`", "Unexpected `;` after `:=`"
87. A dot before a CONFIGURATION global is refused even with VAR_EXTERNAL (F16).
   Program: r := .g
   Today: "'.G' names nothing global: a leading dot takes a global variable, ..."
88. A chain of METHODs each calling the next crashes the compiler, already at 500.
   Program: 500/1000/3000 METHODs
   Today: "RangeError: Maximum call stack size exceeded" (CodeGenerator.bodyEffects)
89. A block reached by a METHOD result through a PROPERTY cannot be called (F128).
   Program: f.M().pc(x := 3)
   Today: "Function block 'Mid' has no method 'pc'"
90. A library INTERFACE cannot be qualified when the sources declare the same name.
   Program: INTERFACE IX in both; IMPLEMENTS LK.IX
   Today: "'LK.IX' names the 'IX' of library LK, which a declaration of the same name hides here"
91. POINTER and VAR_STAT are refused as variable names under iec-3.
   Program: POINTER : INT := 1
   Today: parse error "Expected `END_VAR`, found `POINTER`"
92. TRUNC(2.9999999999) and TO_INT(2.4999999999) are refused in a bound (F204).
   Today: "'TRUNC(...)' is not a constant" / "'2.4999999999' is not a constant"
93. f.GS()^.ps[1] through a returned pointer is refused.
   Program: GS(ADR(s))^.ps[1]
   Today: "Member access on a call result needs a STRUCT or FUNCTION_BLOCK, not a POINTER TO"
94. A character of a STRING behind a returned pointer is refused.
   Program: GS(ADR(s))^.txt[1]
   Today: "An array index on a call result needs an ARRAY, not STRING"
95. ACTION call arguments are refused through a member chain or array element receiver (recorded as scope of item 163).
   Program: `s.f.Act(x := 3)`; `a[0].Act(x := 3)`
   Today: "Method 'Act' of 'FB' has no parameter named 'x'"
96. THIS in a PROGRAM METHOD is undeclared (whether TwinCAT accepts it there is not verified).
   Program: `PROGRAM Main METHOD M : INT M := THIS^.n;`
   Today: "Undeclared variable 'THIS'"
97. Bare THIS (TwinCAT: a pointer) cannot be passed to an ANY input.
   Program: `F(THIS)`
   Today: "Argument 'v' of 'F': the type of 'THIS' is not known here..."
98. Bare RESET in a block extending CTU is the enumeration value when any enumeration has RESET.
   Program: `TYPE M : (RESET, RUN); FUNCTION_BLOCK D EXTENDS CTU ... RESET := TRUE`
   Today: "'RESET' is an enumeration value and cannot be assigned"
99. `iec_standard_fb.CTU` resolves to another library's CTU, so RESET/CU/PV are refused despite the qualifier.
   Program: library CTL declares CTU; `c : iec_standard_fb.CTU`
   Today: "CTU has no input or output named RESET"
100. Whole-array read of a selected inline-ARRAY pointer is refused (a named ARRAY type works).
   Program: `arr := SEL(g, pai, ADR(ai))^`
   Today: "A dereference of a call result needs a POINTER TO or REF_TO a named type..."
101. A REF_TO derived STRUCT is "unrelated" to a REF_TO its base, for compare and store (vendor behaviour not verified).
   Program: `rb = rd`; `rb := REF(d)`
   Today: "Cannot compare REF_TO B with REF_TO D: the targets are unrelated types"
102. REF_TO of two ARRAY types with the same bounds and element cannot be assigned.
   Program: `rai := rb` (A1, A2 both ARRAY[0..1] OF INT)
   Today: "Cannot assign REF_TO A2 to REF_TO A1..."
103. Needing both libraries' G_S beside a library member G_S is refused.
   Program: `LQC.G_S() + LQD.G_S()` with LQD.FQ input G_S
   Today: "Library 'LQD' has a member named 'G_S', like the 'G_S' of library 'LQD' that is renamed beside another library's: not supported"
104. ADR(y) - xw + ADR(y) - ADR(y) stays refused.
   Program: xw := ADR(y) - xw + ADR(y) - ADR(y)
   Today: "An address can only be offset by + or - an integer"
105. A global or INTERFACE two libraries declare cannot be qualified.
   Program: LB.g + LA.g; VAR b : LB.I
   Today: "a name two libraries declare cannot be qualified"
106. A library being compiled cannot use a non-first library's declaration.
   Program: compileStlib of FUNCTION using C2.FQ beside C1
   Today: "a library being compiled can use only the first library's declaration"

### 4 — Wrong code that is accepted, or no warning

107. Writing an ANY input from outside is accepted (XAE refuses).
   Program: fv.v := i with v : ANY on an FB
   Today: builds and runs (1)
108. FOR with an LTIME end value is only a warning in default mode (refused under --strict/iec-3).
   Program: i:INT; e:LTIME:=LTIME#3ms; FOR i := 0 TO e
   Today: builds and runs; warning "FOR end value type LTIME is not compatible"
109. SEL/MUX of pointers plus 1 into an INT stores a truncated address with no diagnostic, also under --strict.
   Program: k:INT; k := SEL(TRUE,q,q)+1; k := MUX(0,q,q)+1
   Today: runs, k = -1607 / -711, no warning (without +1 it warns; plt+1 is refused)
110. ADR into a POINTER TO POINTER input only warns by default and segfaults.
   Program: F(ADR(a)), q : POINTER TO POINTER TO INT, F := q^^
   Today: warning, then access violation (--strict error)
111. p^ := 65 into a dereferenced CHAR is accepted by default while c := 65 is refused.
   Program: q^ := 65
   Today: warning "Cannot assign INT to CHAR" (--strict error)
112. iec-3 FOR-variable warning misses a write through a reference taken in another POU.
   Program: FOR gi ...; Fz does q := REF(gi); q^ := 0 (iec-3)
   Today: no warning; loop runs to its guard
113. linkalways is ignored, so errors in an unused linkalways block are only warnings (TwinCAT compiles it).
   Program: {attribute 'linkalways'} on unused FB with undeclared name
   Today: compiles, = 1; only warning is "Pragma ignored"
114. qualified_only marks only the next VAR_GLOBAL block, so a second block of the list stays bare-visible.
   Program: two blocks, bare b
   Today: accepted, = 2
115. e := DINT#5 into an enumeration is accepted; TwinCAT refuses.
   Today: accepted, = 1
116. e := ES#S1 (another enumeration) is accepted; TwinCAT refuses.
   Today: warning "Implicit conversion from one enumeration type (ES) to another (EN)", = 1
117. An INT enumeration stored in a BYTE is accepted; TwinCAT refuses.
   Program: bb := e
   Today: accepted, = 1
118. x := S1 + 1 of a strict enumeration is accepted; TwinCAT refuses.
   Program: {attribute 'strict'} ES
   Today: accepted, = 2
119. Comparing two STRUCTs is accepted; TwinCAT gives C0066.
   Program: IF a = b
   Today: accepted, = 1
120. INT(4..1) is accepted; TwinCAT refuses.
   Program: i : INT(4..1)
   Today: accepted, = 1
121. __NEW without enable_dynamic_creation is accepted; TwinCAT C0263.
   Program: p := __NEW(INT)
   Today: accepted, = 1
122. STRING(K) with a constant is accepted under iec-3.
   Program: s : STRING(K)
   Today: accepted, SIZEOF = 6
123. A CASE label KA[2] outside the ARRAY, or dividing by a zero constant, compiles and faults at run time (F202).
   Program: CASE i OF KA[2]: / 1/Z:
   Today: exit 3221226505 at run time
124. A getter pointer to constant storage, copied to an ordinary pointer, writes the constant with no diagnostic.
   Program: `gp := kh.PT; gp^.v := 5` (PT = ADR(VAR CONSTANT kc))
   Today: accepted; constant reads 5
125. A positive typed CASE label outside the selector type is neither converted nor reported.
   Program: SINT 44, `CASE s OF INT#300:`
   Today: takes ELSE, no diagnostic
126. `SEL(g, ADR(x), n)` into a REF_TO is accepted silently while `rd := n` is an error.
   Program: `rd := SEL(g, ADR(x), n)`
   Today: no diagnostic; `rd := n`: "An integer is not a reference..."
127. ANY_BIT accepts BOOL and ANY_DATE accepts TIME, unlike Beckhoff's list (IEC Ed. 3 check needed before changing).
   Program: `F(boolVar)` into ANY_BIT; `F(timeVar)` into ANY_DATE
   Today: accepted, diSize 1 and 4
128. A -D constant STRING length is not compared with a VAR_EXTERNAL's literal length.
   Program: GVL s : STRING(LEN_D=20); external STRING(10); store 15 chars
   Today: accepted, warns "cut to 10", LEN = 15 (literal STRING(20) is refused)

### 5 — Wording, speed and housekeeping

129. ARRAY OF subrange input is range-checked on every call even for the same type.
   Program: Fz(x) with x of the parameter's type
   Today: C++ FZ calls iec_subrange_store_each on entry
130. A read-only recursive METHOD still forces argument snapshots.
   Program: G(gv, o.R(3))
   Today: C++ emits iec_snapshot(GV)
131. A METHOD hiding an inherited variable shows an internal '::' debug path.
   Program: FB B VAR A; FB C EXTENDS B METHOD A
   Today: debug leaf "I.O.B::A"
132. IL operator error is reported on another instruction's line.
   Program: IL: LD a / ADD 1 / ADD s / ST a
   Today: error for 'ADD s' (line 5) reported at line 6 'ST a'
133. A library FB's internal VARs are absent from the debug table without a warning (inherited inputs are present).
   Program: library BASE VAR hidden; D EXTENDS BASE; b : BASE
   Today: leaves I.D.INP I.D.OWN I.B.INP only
134. Plain STRING STRUCT member into STRING(254) in-out still warns and copies (default 254 mode).
   Program: F(h.s)
   Today: "bound to a variable of type STRING; passed by copy-in / copy-out"
135. FOR-variable warning ignores assignment order: warns although the reference points elsewhere during the loop.
   Program: q := REF(z); FOR i ... q^ := 0; q := REF(i)
   Today: false warning
136. pointer-byte-arithmetic-e2e needs -lasan, which this g++ lacks.
   Program: g++ -fsanitize=address
   Today: "ld.exe: cannot find -lasan"
137. Importing the compiler takes about 1 s.
   Program: node import of dist/index.js
   Today: 0.83 s
138. A huge CASE range is expanded element by element and crashes the compiler.
   Program: `CASE x OF 0..9007199254740991:` (LINT)
   Today: "Set maximum size exceeded" after 29 s; 0..200000 emits 4 MB of C++
139. The softened-condition re-check still copies checker state per statement; cost is negligible here.
   Program: 3000 statements under 60 `IF plt^`
   Today: 506 ms vs 491 ms at depth 1
140. `**` with BOOL and TIME keeps the operator text.
   Program: `t := b ** t`
   Today: "Operator '**' does not apply to TIME"
141. STRING into a pointer alias does not suggest ADR(...).
   Program: `p := s` (TYPE PS : POINTER TO STRING)
   Today: "Cannot assign STRING to PS"
142. Library STRUCT field and type names are stored upper-cased.
   Program: compileStlib of `STRUCT t : STRING(10)`
   Today: manifest field name "T"
143. POINTER TO ARRAY external mismatch message omits "POINTER TO".
   Program: global POINTER TO ARRAY[0..3], external [0..2]
   Today: "expected 'ARRAY[0..3] OF INT' but found 'ARRAY[0..2] OF INT'"
144. A --no-source library's names show upper-cased in messages.
   Program: two no-source libs declaring MyBlock
   Today: "'MYBLOCK' is ambiguous" (with sources: 'MyBlock')
145. --compile-lib does not add the bundled libs/.
   Program: CLI --compile-lib of an FB using TON
   Today: "Undefined type 'TON'"
146. The ambiguous-name warning for test files is CLI only.
   Program: API analyzeTestFile with two libs declaring F, test calls F()
   Today: no warning; CLI warns
147. Over-approximation hoists calls that take no other lock (whole block counted for one METHOD).
   Program: gs.arr[F()] where F calls o.Cheap, o.Other reads g2
   Today: F() hoisted to __gri_0
148. In-range literal store into an expression-bounded subrange is still a runtime check.
   Program: INT(1+1..2*5); x := 3
   Today: emits iec_subrange_store (literal bounds emit X = 3)
149. Array-of-arrays mismatch message can drop the outer bounds.
   Program: global [0..3] OF [0..1], external [0..1] OF [0..2]
   Today: "expected 'ARRAY OF ARRAY[0..1] OF INT'" (outer-only mismatch shows both bounds)
150. Messages spell an element's identifiers upper-cased.
   Program: a : ARRAY[0..1] OF ARRAY[0..Vx]; a := b
   Today: "ARRAY[0..1] OF ARRAY[0..WX] OF INT"
151. Unbound fault names a library global upper-cased.
   Program: lib myLibRef, read unbound
   Today: "Unbound REFERENCE TO MYLIBREF" (own global: myRef)
152. Same for a global read from a test file.
   Program: CLI --test x := myRef + 1
   Today: "Unbound REFERENCE TO MYREF in TEST"
153. Prior-store warning fires although the reader's own wildcard store overwrote the earlier one.
   Program: w : W; rd : Rd; Rd stores arr[Ix()] := 9 then reads arr[1]
   Today: "which the FB_init of 'W' before it may not store: the read may be stale"

### Found after the audit

- A constant ARRAY of a library's type in an ARRAY bound: `ARRAY[0..KA[0]]` is refused (package 1D).
- `s.pw^.1` with a STRUCT member whose type is an alias of a POINTER TO fails (package 2A).
- g++ errors: `F(a1)` with an enumeration value for a REFERENCE TO ARRAY input; `FK(x)` with x a REFERENCE TO an
  INTERFACE; `g(o => e)` with a REFERENCE TO output into a plain enumeration; `p^.kw` and `w.kb` with a named bit;
  `COLOR.a` of a library's global (package 2A).
- The TwinCAT set accepts `SEL(g, ADR(s), p)` with a STRING(10) and a POINTER TO STRING(20); the default refuses it.

## Libraries built by an earlier compiler

Rebuilding the library solves these:

- An old archive's ARRAY global of a block is not detected, so its FB_init silently does not run (simulated by stripping records and chunk).
- A library chain in a pre-#109 archive stays unjudged (simulated: properties and extends removed).
- A pre-133 archive cannot describe a library ARRAY[*] alias, so an ARRAY of it is accepted (simulated by deleting arrayShape).
- A library STRING member with no recorded length (old archive only) is taken as 254 in default mode.

## Not run in the audit

- Other TwinCAT statement syntax remains to be checked.
- TypeClass/diSize never measured on XAE for USINT..LTOD, VAR_IN_OUT, ARRAY[*], THIS^, 32-bit, bit pValue.
- Older-archive and native-source library blocks in that check.
- Test-file ambiguity warnings come only from the CLI.
- Names in an unlowered ACTION are not walked for chunk dependencies.
- Archives built earlier keep the extra chunk dependencies until rebuilt.
- Library-slot error spelling (HANDOFF says item 11 merged; block named in two cases stays upper-cased).
- G: extension strict setting and atomic vitest globalSetup.
- Two output-capture test titles still say "refuses".
- With stripped library constant values and the feature off, a hidden LC.N bound's second error names N.
- Sized-string debug leaves untested under STRUCPP_THREADED (test coverage gap).
- No strict setting in the extension; vitest globalSetup rewrites dist/ non-atomically.
- No CLI test for --lib-st-namespace.
- Coverage gate / 7 skipped tests on S15 branches (history).
- Extension server calls analyzeTestFile without source AST or strict flag.
- cli-union.test.ts failed once under load.
- IL column for codegen warnings.
- Extension cursor-context matches single-quoted TEST names only.
- Development-built archives keep old failures until rebuilt.
- Old default-mode archive STRING(20) in-out.
- "incomplete" debug entries are not collapsed.
- Archives older than #210 keep ArrayView& METHOD prototypes.
- Stale vscode-extension/runtime/test in a VSIX; testParser removal changelog line.
- S12 iec-4, C6 and S8 wait for the Edition 4 text.
- Errors from toolkit library declarations; "not this repository".
- Toolkit must re-pin the compiler and enable qualified_only_attribute.
- UINT128 UNION and BIT-field STRUCT initialiser said to fail g++; source never obtained.
- VAR_OUTPUT without initial value is reset on each call; TwinCAT was not run.
- An archive built before the change keeps final in its C++ and a forward fails g++.
- That TwinCAT dispatches a redeclared ACTION like a METHOD is an assumption.
- A library enumeration value named Null is used only where its enumeration is needed; not probed in TwinCAT.
- Older archives record no ABSTRACT, so blocks are not checked against them (new archives are: refused correctly).
- Libraries built before with REFERENCE TO / POINTER TO an INTERFACE have the old C++ type.
- Values TwinCAT gives at run time for forward-reading initial values are unknown.
- Toolkit still pins an older compiler plus a local patch.
- Test-program default deadlines (5 s / 10 s) are a test-harness setting.
- Codegen fallback without symbol tables is name-keyed.
- ANY descriptors assume a 64-bit runtime.
- The vscode-extension completion change is untested.
- Toolkit records (items 142, 144, and 145+ at H:1268) still to be copied into the other repository.
- An older library archive without recorded parameter shapes stays unchecked.
- TYPE_CLASS values 39..48 are not verified against TwinCAT.
- No cross-library tests for accessor/vendor/array-bounds lowerers; mixed legacy/modern in-out inheritance untested (test gaps).
- Clash renames can drop the chunk-dep preference; the FB_init flat fallback names blocks by C++ name.
- "Exotic THIS^.r binding and shared spelling map" can misname a fault path; the notes give no shape to build.
- G7: library-slot METHOD rename message keeps upper case for a two-case block name, interface METHOD or ACTION.

## Waiting

- S12, the `iec-4` profile: waits for the text of Edition 4.
- `FB_exit` when the program stops: needs a stop hook in the runtime.

## Decisions: left as they are

- ADR of a constant builds under the TwinCAT set (source and library), and p^ := 9 changes the constant.
- Messages name the IEC parameter name.
- A bare RESET in a derived block is the enumeration value when any enumeration has one.
- iec_standard_fb.CTU refuses RESET when another library also declares a CTU.
- Test JSON's differing copies kept.
- d.pf.P through a library base stays refused in a test.
- C++14 boards build the generated code with a warning.
- An inner ARRAY[*] in a test file's array of arrays is refused.
- Twice-reached library interface refused; cppName manifest note; mixed-name library slot parked ("Notes, no change planned").
- Query source not extending IQueryInterface only warns (user 2026-12-05: "warns, an error under --strict").
- Pointer arithmetic leaving its object assumed inside ("documented limit").
- FOR bound re-evaluated each iteration when the loop alters it (warning: "the loop runs as written").
- REAL into an integer truncates (user 2026-11-29: "leave as is, open until checked on a real XAE").
- 5 - dt refused while 5 - ldt warns by default (rule: error by default only if g++ fails or runs wrong).
- EXPT(w+1,2) on WORD: "the base of EXPT is ANY_REAL ... Table 29 note f".
- FB_exit at program stop for static instances "stays open: it needs a stop hook".
- BYTE element into a POINTER TO; "By ruling".
- Second full compile on a runtime-name collision, "Kept on purpose".
- By-reference parameters must match the INTERFACE exactly, "stay exact".
- Narrowing store, too-wide literal, equal CASE labels only warn: "Kept different from TwinCAT".
- A redeclared member of another result type hides the base's, "with a warning".
- .FU() in a block with a METHOD FU, "refused on purpose" (F73).
- A returned STRUCT's member as FUNCTION VAR_IN_OUT is refused here "and by XAE".
- BY F() evaluated twice per iteration, TwinCAT three times: "left on purpose" (F181).
- Omitted METHOD input of a block type does not run FB_init, "On purpose" (F192).
- VAR_INST FB_init argument naming another VAR_INST variable "stays accepted" (XAE refuses).
- Override of a library METHOD returning an ARRAY of an inline enumeration does not match, "left on purpose" (F207).
- ADR of an extending INTERFACE variable into POINTER TO the base is refused, "Stricter than TwinCAT".
- INTERFACE compared with a block is accepted "as before" (TwinCAT C0066).
- pf := ADR(q) into POINTER TO a block accepted "as in TwinCAT", faults when read.
- A REFERENCE TO is no FOR control variable, "on purpose".
- REFERENCE TO as VAR_OUTPUT "stays accepted" (TwinCAT C0222).
- STRING(Bb) of a bare enumeration value is refused, "pinned" by a test.
- EQ(f.P, 0) stays refused: TwinCAT has no EQ() in ST.
- A legacy archive loaded after a shared one cannot be qualified, "documented limit: load it first".
- A library block's plain VAR stays refused outside, "compat limit, documented".
- Inside a CASE element, name : is a label of the CASE, "documented limitation".
- PROGRAM ACTION VAR_IN_OUT pins are refused ("Scope: ... PROGRAM ACTION VAR_IN_OUT pins are refused").
- Archives built before `arrayShape` cannot expose a library ARRAY[*] alias ("rebuild needed").
- Implicit REF_TO member/bit access (`rs.i`, `rw.3`) "stay refused"; `rw^.3` works.
- Untyped 16#FFFFFFFF in a bound is 4294967295 ("no type to wrap to").
- "Accepted: what only worked because the last library won now fails as the same source in a program does".
- `--list-tests --json` summary and the "build or run failed" diagnostic stay as they are ("Left as is (TC Toolkit reads it)").
- Splitting type-checker.ts is "out of scope".
- `ABS(ADR(x))` and `MAX(p, 0)` "stay refused".
- ANY on PROGRAM inputs, VAR_OUTPUT, VAR_IN_OUT, locals, results is "refused with a clear error".
- An FB's stored ANY descriptor read after the variable is gone is "undefined, unchecked, DIALECTS.md".
- Archives built earlier keep extra chunk dependencies "until rebuilt".
- Folding uses the declared initial value, not a body write.
- ADR(kp^), SIZEOF, locals hiding a constant stay accepted; ADR through VAR_EXTERNAL CONSTANT and of VAR_INPUT CONSTANT stay refused: "Kept refused (coordinator)".
- A bare X two libraries declare stays the first -L library's and warns (item 98, user 2026-12-08).
- LWORD into a POINTER TO VAR_IN_OUT is copied in/out "with the warning"; values are right.
- An archive without fbInitReads exists only from unmerged commits.
- Warning when the instance's FB_init never writes what is read: "accepted by the coordinator".
- CONFIGURATION globals cannot hold FBs ("unchanged").
- A user TYPE named __INLINE_ARRAY_* shows as an array in messages: "Known limit (coordinator decision".
- The lenient default without a dialect flag stays (user, 2026-12-24; S8 dropped).
