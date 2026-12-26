# Bundled compiler: source and licences

This directory holds the external IEC 61131-3 compiler that *TC Toolkit: Build Project* runs, as
a separate Node.js process. It is **STruC++**, distributed under the **GNU General Public
License version 3** (`LICENSE`; the licensing overview is `COPYING`, the runtime library
exception `COPYING.RUNTIME`). The extension's own licence does not cover these files.

## Corresponding source

- Repository: https://github.com/AbuShaqra/STruCpp
- Commit: `762ca6e9955f28a3fccf586b36aeab81fb82f751`
- Source at that commit: https://github.com/AbuShaqra/STruCpp/tree/762ca6e9955f28a3fccf586b36aeab81fb82f751
- Compiler version: 0.7.0
- Built with: `npm ci && npm run build:bundle` (Node.js 22 or newer)
- `compiler.cjs` is that build's `dist/strucpp-bundle.cjs`, renamed; `libs/` holds three of the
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
| `compiler.cjs` | 6680236 | `619ff97962135537b9f96a74951afb5923eca588a7c22d5baa59fe4871edafea` |
| `libs/iec-standard-fb.stlib` | 127471 | `9923f9edaf993fc939719dfc514bc97bf1db6cd2b2b08ffea1a0f4689dcb7086` |
| `libs/iec-std-functions.stlib` | 42018 | `73d0d36c236d0bb1564b208d1d0961d56372fc7dd51d807dbbb42b177313f059` |
| `libs/dialects/twincat3-standard.stlib` | 67388 | `c8295444d49b8eae4d0cdb9ade0425827cb1f78a375851bdcd80a61ab66c909b` |
| `include/debug_dispatch.hpp` | 46970 | `1cd696ae87dc33bb649426be732a4bebd7fbe13ccc8dda565a1dc0fca3e791be` |
| `include/debug_table.hpp` | 11466 | `7d4c7f16b8ca48f19fb4693bcaed019680d98a4efcd7ac08e4708f2a32116134` |
| `include/iec_any.hpp` | 3960 | `4f161afe6a8c4e44441f63494c47b9598d3f91efaf5bb04a3a7f78f59d417fdf` |
| `include/iec_array.hpp` | 48635 | `eaf5bca6905503953f0b7f1581f179bcb99c9e2a74ae8acf213650336d559ca6` |
| `include/iec_char.hpp` | 6093 | `369f2378cf3e954ceeee3c716d1293913c77b0bfafcb25b45917709a1519f103` |
| `include/iec_cp1252.hpp` | 5100 | `ffd554ca3b28ad2312eddba086e827980a9eff018b26109a02249d3eaf4c88bd` |
| `include/iec_date.hpp` | 9016 | `fc3e232e1b3144acac6cb4c8e7ec55e2dbc8f9d52f142e345683eab027e45e0b` |
| `include/iec_dt.hpp` | 12130 | `08249cf249d6940489f873020cd6c42a092920b054951911c0307cd532948ae3` |
| `include/iec_enum.hpp` | 13622 | `64f25631f92d232c5ce20e5047ba3f7f4f4cd9e8cfeb8db7e3dac99756aad6c2` |
| `include/iec_fault.hpp` | 16082 | `30aac09604cfe20ef9f60925c9c7a28f88b762fa6fe19717cdc0bf55605478cc` |
| `include/iec_force.hpp` | 25207 | `16e22b0006ed19fb25cb347971ec1e72d82fa40abebe3f5a2730fef207898b34` |
| `include/iec_global.hpp` | 8282 | `af9ce2be327ec885c44352773a266a86c10c233b9c3aa992ae0f8c24437d8010` |
| `include/iec_located.hpp` | 8521 | `112181c075866e0b92a223dd885438434e69dcee548c1637f535b37d33733b49` |
| `include/iec_memory.hpp` | 9184 | `5e27765ff1029fde1a3e22584cfc3acecedff952d044bb0d1e54441887c0c1fb` |
| `include/iec_mock.hpp` | 3678 | `447e2033e2b1187cfd7c779f5dd58081c51b43a55fde2a9bf6a2a67d609a43aa` |
| `include/iec_pointer.hpp` | 78852 | `67a503d8b8aa5b4924c236610e08d80e3daf20d2f24c328e5774d17fbb0301be` |
| `include/iec_ptr.hpp` | 17731 | `e122df5452c99cf4c0c74a119df778da24f451145408245e48dce063b611c0db` |
| `include/iec_retain.hpp` | 18159 | `88044ceabc9760c6b67a42e95226b121d5c0051206a1f70707b1e5498e01aeae` |
| `include/iec_std_lib.hpp` | 136966 | `4fb636c8bcee15130b7c5543f14256d2ab03e890fb706863249f57a9f696196c` |
| `include/iec_string.hpp` | 52241 | `fd727838165d8a625d3cc4a3c2e9b8007eb5cc600e471629ab4f82999a3afff9` |
| `include/iec_struct.hpp` | 6761 | `188f89c51237c29bc20ba756973304ef591fe3eb307f4e253ecc425cad7d01dd` |
| `include/iec_subrange.hpp` | 11126 | `0e4a4a956dd2e017fbb4a9ca8e93a8aa89a5b9c84dae81d3464896c1032ae8d1` |
| `include/iec_test.hpp` | 28934 | `eaec625d458baf415a59bacf064f33ff4dac0596f7ebf6377fac9e6096a87bdd` |
| `include/iec_time.hpp` | 9082 | `3d37b2627d0cb74af5129daa2f476e135ee97579b5029ca95cb5b723111b4a87` |
| `include/iec_tod.hpp` | 6961 | `1d12d0730135bf1e1c1a2c4749bf79679ca1f14b3c3890e677f1c1e7e5068dbf` |
| `include/iec_traits.hpp` | 24328 | `14bb3437d29dc47efca6ebd3462646edc4cb21c92cdd7662e206b0495f6b9376` |
| `include/iec_types.hpp` | 19258 | `937a461d4419afd5633840f4e6cbcfd5c216c94c3e96c31804e2532333a344bd` |
| `include/iec_union.hpp` | 28723 | `a61f949a198f9c33caded1cd97168dcd2bb93f57782fb2f01af8994f35909a6b` |
| `include/iec_var.hpp` | 34452 | `9a71bab1a247a74c10f5756adea40d64637c6672a65d86bd784c2b98b39275f2` |
| `include/iec_wstring.hpp` | 32255 | `0749537a282d9f549022d3e57dffd56cd11547ead7d4aba9327da603b859b5b0` |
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
