# Bundled compiler: source and licences

This directory holds the external IEC 61131-3 compiler that *TC Toolkit: Build Project* runs, as
a separate Node.js process. It is **STruC++**, distributed under the **GNU General Public
License version 3** (`LICENSE`; the licensing overview is `COPYING`, the runtime library
exception `COPYING.RUNTIME`). The extension's own licence does not cover these files.

## Corresponding source

- Repository: https://github.com/AbuShaqra/STruCpp
- Commit: `a6a45a34b4f1daee0c074914438ecd101c7ff19d`
- Source at that commit: https://github.com/AbuShaqra/STruCpp/tree/a6a45a34b4f1daee0c074914438ecd101c7ff19d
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
30 of the 30 headers carry that SPDX line themselves.

## Files

| File | Bytes | SHA-256 |
| --- | --- | --- |
| `compiler.cjs` | 5980089 | `2e230f1a7c9e45066099c05a30a77bc25e8d1061f4c8f7c8123e522c0adfa089` |
| `libs/iec-standard-fb.stlib` | 123621 | `4532ba35e2ca8fa3ab5244ceab3e5399ab0ee191340473b5638e6aded6fb938d` |
| `libs/iec-std-functions.stlib` | 31659 | `939d034c666f49c02cf794ba4ffe3952df96a97a1976a8f272826b632b18bd26` |
| `include/debug_dispatch.hpp` | 46963 | `ab10afe2a1e1cb0238bf1b810c8b9ccba1869986197dd26a733bf902563c195d` |
| `include/debug_table.hpp` | 10765 | `ca030031d22c45f32aa3dd71fda925791aaebfe250ab7bc378d2e99794e2ebd3` |
| `include/iec_any.hpp` | 3960 | `4f161afe6a8c4e44441f63494c47b9598d3f91efaf5bb04a3a7f78f59d417fdf` |
| `include/iec_array.hpp` | 47622 | `8cd8d944408ecdff883586a9ec30ca5bbf0c7e5f81687089f7668b5c966607d7` |
| `include/iec_char.hpp` | 6093 | `369f2378cf3e954ceeee3c716d1293913c77b0bfafcb25b45917709a1519f103` |
| `include/iec_cp1252.hpp` | 5100 | `ffd554ca3b28ad2312eddba086e827980a9eff018b26109a02249d3eaf4c88bd` |
| `include/iec_date.hpp` | 9016 | `fc3e232e1b3144acac6cb4c8e7ec55e2dbc8f9d52f142e345683eab027e45e0b` |
| `include/iec_dt.hpp` | 12130 | `08249cf249d6940489f873020cd6c42a092920b054951911c0307cd532948ae3` |
| `include/iec_enum.hpp` | 13622 | `64f25631f92d232c5ce20e5047ba3f7f4f4cd9e8cfeb8db7e3dac99756aad6c2` |
| `include/iec_fault.hpp` | 15618 | `9dd541150fbf1dbc1a8bf58c5a8bdeeb7cf945dd4919774a1e48bdd9c99a0374` |
| `include/iec_force.hpp` | 21813 | `5366e45344347c8f5caaf632df52afba7af7666083a4f2e38eb63d3c1924c841` |
| `include/iec_global.hpp` | 8186 | `9b53040a2466cc9ca4d4dc70122e7ac44202786148510ca2724185bbe1fe1b31` |
| `include/iec_located.hpp` | 8521 | `112181c075866e0b92a223dd885438434e69dcee548c1637f535b37d33733b49` |
| `include/iec_memory.hpp` | 4502 | `004976ec4894fd6f8e400212ed8355c6a6d96e09314544b74c1a4a6d65063cee` |
| `include/iec_mock.hpp` | 1507 | `5d5b382011acaa93173dcde4795c67d6cc17019b71b9a3fe30f594279047b0ea` |
| `include/iec_pointer.hpp` | 78868 | `0236433e71f2b17528dce88a6f566c2e40ec168d53b6c5db3a719af420da076c` |
| `include/iec_ptr.hpp` | 17591 | `613a6de6a6181b6211a4be4d0ff1502936ab509c0d2bf74552177506e93d086d` |
| `include/iec_retain.hpp` | 13561 | `50c76344ed8069c9accb948f65187a2497a84d86182307b26fa15e8ef8d89600` |
| `include/iec_std_lib.hpp` | 126779 | `8516cc9d8d7f10c706f8cdcaf9a1ad2b72900b2c0aa1a11759fbf0be1ce2ef8a` |
| `include/iec_string.hpp` | 48156 | `7c52c0a6523958024e1ed4e3b34e8de26eecc68ab26bcf2fb120620d960105c2` |
| `include/iec_struct.hpp` | 6761 | `188f89c51237c29bc20ba756973304ef591fe3eb307f4e253ecc425cad7d01dd` |
| `include/iec_subrange.hpp` | 11126 | `0e4a4a956dd2e017fbb4a9ca8e93a8aa89a5b9c84dae81d3464896c1032ae8d1` |
| `include/iec_test.hpp` | 28558 | `7a1d22e77f3746d087b8a89fda915bee87f54186c84b1e92248770c890e92080` |
| `include/iec_time.hpp` | 9082 | `3d37b2627d0cb74af5129daa2f476e135ee97579b5029ca95cb5b723111b4a87` |
| `include/iec_tod.hpp` | 6961 | `1d12d0730135bf1e1c1a2c4749bf79679ca1f14b3c3890e677f1c1e7e5068dbf` |
| `include/iec_traits.hpp` | 24328 | `14bb3437d29dc47efca6ebd3462646edc4cb21c92cdd7662e206b0495f6b9376` |
| `include/iec_types.hpp` | 19258 | `937a461d4419afd5633840f4e6cbcfd5c216c94c3e96c31804e2532333a344bd` |
| `include/iec_union.hpp` | 28723 | `a61f949a198f9c33caded1cd97168dcd2bb93f57782fb2f01af8994f35909a6b` |
| `include/iec_var.hpp` | 34070 | `87952c5a8f89adc702a3560f5ec0ce0af04b2d2f0d618d2d03736a902e31723c` |
| `include/iec_wstring.hpp` | 32546 | `d6fa8b776cc406f97f51415e473e6f3065818968dc4cab11ed5b722aea8caaa4` |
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
