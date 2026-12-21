# Bundled compiler: source and licences

This directory holds the external IEC 61131-3 compiler that *TC Toolkit: Build Project* runs, as
a separate Node.js process. It is **STruC++**, distributed under the **GNU General Public
License version 3** (`LICENSE`; the licensing overview is `COPYING`, the runtime library
exception `COPYING.RUNTIME`). The extension's own licence does not cover these files.

## Corresponding source

- Repository: https://github.com/AbuShaqra/STruCpp
- Commit: `084b4177e9ebf085fe996d7c9578733ecead90fe`
- Source at that commit: https://github.com/AbuShaqra/STruCpp/tree/084b4177e9ebf085fe996d7c9578733ecead90fe
- Compiler version: 0.7.0
- Built with: `npm ci && npm run build:bundle` (Node.js 22 or newer)
- `compiler.cjs` is that build's `dist/strucpp-bundle.cjs`, renamed; `libs/` holds two of the
  libraries the same build writes to `libs/` (their sources are under `libs/sources/` in the
  repository).
- `include/` holds the C++ runtime headers of the same commit (`src/runtime/include/`, every
  `.hpp`). Build Project's optional g++ build compiles the generated C++ against them.

## Licence of the runtime headers

The fork's `COPYING` lists `src/runtime/include/*.hpp` as **GPL-3.0-only WITH
STruCpp-runtime-exception** (`LICENSE` and `COPYING.RUNTIME`): the exception lets C++ generated
from a user's program include them without the program becoming GPL-licensed.
29 of the 29 headers carry that SPDX line themselves.

## Files

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `compiler.cjs` | 4278954 | `79c685d3d5110d48e784bd4135c1896368a5199e1e7eba62d6487af155e465c8` |
| `libs/iec-standard-fb.stlib` | 113179 | `5abe701335d0e9843b1fbb60ade74ad8adeec6c38d918e289e8ca454eeac2e57` |
| `libs/iec-std-functions.stlib` | 31715 | `55e89aa8ff18ad7e430faba5518919663f9a64e9335cd2cd4074d18bb7750a9b` |
| `include/debug_dispatch.hpp` | 46963 | `ab10afe2a1e1cb0238bf1b810c8b9ccba1869986197dd26a733bf902563c195d` |
| `include/debug_table.hpp` | 10765 | `ca030031d22c45f32aa3dd71fda925791aaebfe250ab7bc378d2e99794e2ebd3` |
| `include/iec_any.hpp` | 3960 | `4f161afe6a8c4e44441f63494c47b9598d3f91efaf5bb04a3a7f78f59d417fdf` |
| `include/iec_array.hpp` | 40470 | `1e3139d4c2b73c1be36b6218a4523a0820f7d69913e34ba1e96107adad74c262` |
| `include/iec_char.hpp` | 6093 | `369f2378cf3e954ceeee3c716d1293913c77b0bfafcb25b45917709a1519f103` |
| `include/iec_cp1252.hpp` | 5100 | `ffd554ca3b28ad2312eddba086e827980a9eff018b26109a02249d3eaf4c88bd` |
| `include/iec_date.hpp` | 8999 | `5d108563e252689b122856f16e622190b7bc5c9006c5b9b04c3a70d835035992` |
| `include/iec_dt.hpp` | 12130 | `08249cf249d6940489f873020cd6c42a092920b054951911c0307cd532948ae3` |
| `include/iec_enum.hpp` | 11295 | `3fee8e221f9f565c8eb2cb10e5cd998c1c6808d9af723d1d11a74f204dc53120` |
| `include/iec_fault.hpp` | 15188 | `16faaa945584d664c219e58a495f6b3aed992a06860511ac081e542fb0066a8f` |
| `include/iec_force.hpp` | 21813 | `5366e45344347c8f5caaf632df52afba7af7666083a4f2e38eb63d3c1924c841` |
| `include/iec_global.hpp` | 8186 | `9b53040a2466cc9ca4d4dc70122e7ac44202786148510ca2724185bbe1fe1b31` |
| `include/iec_located.hpp` | 7767 | `b0977c93a798453c4d2d2c202658a4e70a13aac0c88924c2f9d58a1a6cecdb48` |
| `include/iec_memory.hpp` | 2488 | `a1f957d08c1ad0b73ee8c13f736bd510b9d43a79e6d4655debcbcfe8ae109d80` |
| `include/iec_pointer.hpp` | 62891 | `de435af2e68860a5fb0af220662f81ae37c1d6c4891d5f764c7c43fa5d56619d` |
| `include/iec_ptr.hpp` | 16084 | `9cd6b602637bc1d049fdb44cd4ad542406d24facfc424f02838a098befd7c2f0` |
| `include/iec_retain.hpp` | 13561 | `50c76344ed8069c9accb948f65187a2497a84d86182307b26fa15e8ef8d89600` |
| `include/iec_std_lib.hpp` | 108633 | `5b9acb3f10fc6d3033defd14203f5f13139582d8cc4e4254acc3babf81540023` |
| `include/iec_string.hpp` | 40987 | `e4c89c0dfa38975ff2e4b9c37c9793f09a8fea7870ccff3d6ca227e0a3fff052` |
| `include/iec_struct.hpp` | 4132 | `9cfa97b745600e15fde1de598ce53b926df86ab6e1e1fc10a10614a09a19e110` |
| `include/iec_subrange.hpp` | 11126 | `0e4a4a956dd2e017fbb4a9ca8e93a8aa89a5b9c84dae81d3464896c1032ae8d1` |
| `include/iec_test.hpp` | 24100 | `dcc01b7beb70a43c603eb74ac0ad97478999c41f0bef1682084ca584a08d0539` |
| `include/iec_time.hpp` | 8046 | `718bd8bd52358596a4b014fb1ef319dd0f965cfbbf2ee1fc15166b73a27a90f2` |
| `include/iec_tod.hpp` | 6961 | `1d12d0730135bf1e1c1a2c4749bf79679ca1f14b3c3890e677f1c1e7e5068dbf` |
| `include/iec_traits.hpp` | 24328 | `14bb3437d29dc47efca6ebd3462646edc4cb21c92cdd7662e206b0495f6b9376` |
| `include/iec_types.hpp` | 19068 | `2857c36904b78104cd1d66cfb4c4f2270bd7214b41a0cdb97c786119c5e18fe8` |
| `include/iec_union.hpp` | 24830 | `d1a5d8005484fcb1c0720b3b7421925944e0f2b91e75221f4fcec4ea12fcfd80` |
| `include/iec_var.hpp` | 30608 | `efb37f425f901a26cc96c0035aa519ad0b1543a07c6f5a0f29f34b9cf84e0fb2` |
| `include/iec_wstring.hpp` | 25479 | `942c0e5658cc23ea2ea9006050f562ac662fdd442d3e27ff30ac25023b3bf5b2` |
| `LICENSE` | 35149 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `COPYING` | 3000 | `653c4d1a539c26aab9fdaa922a2f57a701ddccfcad23c70402a70f70755babfc` |
| `COPYING.RUNTIME` | 2410 | `2a130ebb008c28e7aea8e6014295636a14e86fe26295b825a38b5acac65a4916` |
| `third-party/chevrotain-LICENSE.txt` | 11358 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| `third-party/lodash-es-LICENSE.txt` | 1952 | `f71e8ed126b46346494aad5486874cd8f0aafe95092ed67d2e3cb6110f939abc` |

## Third-party components inside `compiler.cjs`

| Package | Version | Licence | Licence text |
| --- | --- | --- | --- |
| chevrotain | 11.0.3 | Apache-2.0 | `third-party/chevrotain-LICENSE.txt` |
| @chevrotain/gast | 11.0.3 | Apache-2.0 | `third-party/chevrotain-LICENSE.txt` |
| @chevrotain/regexp-to-ast | 11.0.3 | Apache-2.0 | `third-party/chevrotain-LICENSE.txt` |
| @chevrotain/utils | 11.0.3 | Apache-2.0 | `third-party/chevrotain-LICENSE.txt` |
| lodash-es | 4.17.21 | MIT | `third-party/lodash-es-LICENSE.txt` |

Written by `scripts/vendor-compiler.js`; do not edit by hand.
