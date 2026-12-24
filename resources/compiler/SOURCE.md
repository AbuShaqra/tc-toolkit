# Bundled compiler: source and licences

This directory holds the external IEC 61131-3 compiler that *TC Toolkit: Build Project* runs, as
a separate Node.js process. It is **STruC++**, distributed under the **GNU General Public
License version 3** (`LICENSE`; the licensing overview is `COPYING`, the runtime library
exception `COPYING.RUNTIME`). The extension's own licence does not cover these files.

## Corresponding source

- Repository: https://github.com/AbuShaqra/STruCpp
- Commit: `39b9762a85fe8cf0717ef06ff6c08657b2ee7c4d`
- Source at that commit: https://github.com/AbuShaqra/STruCpp/tree/39b9762a85fe8cf0717ef06ff6c08657b2ee7c4d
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
| `compiler.cjs` | 5064726 | `fc9b70e5ca7ff0484131838709d6df721c34cd2705f6fe9e6d87de7400d676f4` |
| `libs/iec-standard-fb.stlib` | 115467 | `f1f5254d8c2e9ee5bcbe382d37d29f1ce72d082c124ff338891f0732a997e5bf` |
| `libs/iec-std-functions.stlib` | 31715 | `55e89aa8ff18ad7e430faba5518919663f9a64e9335cd2cd4074d18bb7750a9b` |
| `include/debug_dispatch.hpp` | 46963 | `ab10afe2a1e1cb0238bf1b810c8b9ccba1869986197dd26a733bf902563c195d` |
| `include/debug_table.hpp` | 10765 | `ca030031d22c45f32aa3dd71fda925791aaebfe250ab7bc378d2e99794e2ebd3` |
| `include/iec_any.hpp` | 3960 | `4f161afe6a8c4e44441f63494c47b9598d3f91efaf5bb04a3a7f78f59d417fdf` |
| `include/iec_array.hpp` | 40470 | `1e3139d4c2b73c1be36b6218a4523a0820f7d69913e34ba1e96107adad74c262` |
| `include/iec_char.hpp` | 6093 | `369f2378cf3e954ceeee3c716d1293913c77b0bfafcb25b45917709a1519f103` |
| `include/iec_cp1252.hpp` | 5100 | `ffd554ca3b28ad2312eddba086e827980a9eff018b26109a02249d3eaf4c88bd` |
| `include/iec_date.hpp` | 8999 | `5d108563e252689b122856f16e622190b7bc5c9006c5b9b04c3a70d835035992` |
| `include/iec_dt.hpp` | 12130 | `08249cf249d6940489f873020cd6c42a092920b054951911c0307cd532948ae3` |
| `include/iec_enum.hpp` | 11650 | `75cf4b55aadfb562a22796159b86ee23718cf24493c94454a5cf57070c5ff2d9` |
| `include/iec_fault.hpp` | 15188 | `16faaa945584d664c219e58a495f6b3aed992a06860511ac081e542fb0066a8f` |
| `include/iec_force.hpp` | 21813 | `5366e45344347c8f5caaf632df52afba7af7666083a4f2e38eb63d3c1924c841` |
| `include/iec_global.hpp` | 8186 | `9b53040a2466cc9ca4d4dc70122e7ac44202786148510ca2724185bbe1fe1b31` |
| `include/iec_located.hpp` | 7767 | `b0977c93a798453c4d2d2c202658a4e70a13aac0c88924c2f9d58a1a6cecdb48` |
| `include/iec_memory.hpp` | 2977 | `8b16a08b9e372b4d496873ac9f70254bd5c2841d29169abaacddda22ace5ca77` |
| `include/iec_pointer.hpp` | 72425 | `046b3d0d0c29a0da5fede905dbdc6036d6c6f17af538fef93543fd157d5a56e1` |
| `include/iec_ptr.hpp` | 16740 | `2d6dc22c0718460ae4d9fd0600cbd4523a4b1996d56611438c446433ee2b628e` |
| `include/iec_retain.hpp` | 13561 | `50c76344ed8069c9accb948f65187a2497a84d86182307b26fa15e8ef8d89600` |
| `include/iec_std_lib.hpp` | 112713 | `11fb83a56b87495d448517036f02c97149fbedadbdd05420eba88e7b44fca10f` |
| `include/iec_string.hpp` | 44979 | `7fb531814def420e0e641cb4c17481ced95339040e5f05f6d8420f1f8eb1da3f` |
| `include/iec_struct.hpp` | 5299 | `a8d8b27ac20b657b09b5572c64b51af3045b7681f8ff57a0bd6e894cf81568ff` |
| `include/iec_subrange.hpp` | 11126 | `0e4a4a956dd2e017fbb4a9ca8e93a8aa89a5b9c84dae81d3464896c1032ae8d1` |
| `include/iec_test.hpp` | 21372 | `87cce6bebda7ceaed0c68b5b3da34ba2fb70fbe2b03847f03f15f2b999211b68` |
| `include/iec_time.hpp` | 8046 | `718bd8bd52358596a4b014fb1ef319dd0f965cfbbf2ee1fc15166b73a27a90f2` |
| `include/iec_tod.hpp` | 6961 | `1d12d0730135bf1e1c1a2c4749bf79679ca1f14b3c3890e677f1c1e7e5068dbf` |
| `include/iec_traits.hpp` | 24328 | `14bb3437d29dc47efca6ebd3462646edc4cb21c92cdd7662e206b0495f6b9376` |
| `include/iec_types.hpp` | 19258 | `937a461d4419afd5633840f4e6cbcfd5c216c94c3e96c31804e2532333a344bd` |
| `include/iec_union.hpp` | 28723 | `a61f949a198f9c33caded1cd97168dcd2bb93f57782fb2f01af8994f35909a6b` |
| `include/iec_var.hpp` | 31116 | `52c986f8aa101d1a39ade8943a7b70e5cef4de902afd06af824d9cc0322bb076` |
| `include/iec_wstring.hpp` | 31286 | `2a58b2ad3fec8b76f313f047d1d7fc2371655d7e7add04a49dac788aed846961` |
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
