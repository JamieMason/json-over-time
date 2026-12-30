# Changelog

## 1.0.0 (2026-12-30)

### ⚠ BREAKING CHANGES

* **core:** jsonOverTime, JsonOverTime and JsonListenerV6 are removed. fromFetch and fromStream require explicit selectors. Use selectJson(selector, listener) and pass [EACH] for array items or [] for the root.
* **core:** remove the EACH import and use ['*'] for array elements. A standalone '*' segment no longer selects a literal object key named '*'.

### Features

* **bench:** add a repeatable suite with saved reports ([985063a](https://github.com/JamieMason/json-over-time/commit/985063a93a8cb92ab1fa27e7037a9941e3f6e016))
* **bench:** compare adaptive and fixed windows in reversible order ([bfe7652](https://github.com/JamieMason/json-over-time/commit/bfe765205e894161fbac8ee0cebb24c028ba29c9))
* **bench:** compare all parser versions ([c11a2a9](https://github.com/JamieMason/json-over-time/commit/c11a2a9185334b6760061eb6ca3b8d337e9c7a7a))
* **bench:** compare coalescing on ready and bursty streams ([ebae29d](https://github.com/JamieMason/json-over-time/commit/ebae29dfdf2b20ecb6abac91776cef54037d0e2e))
* **bench:** compare file streaming with response.json() ([4f4a427](https://github.com/JamieMason/json-over-time/commit/4f4a4274c99da7495bff3927a84b55c1f5e8aae6))
* **bench:** compare picking fields with manual projection and separate selectors ([c7d27f5](https://github.com/JamieMason/json-over-time/commit/c7d27f57ad285789f226eb38774200430b4641b8))
* **bench:** compare streaming selectors in isolated processes ([7eef412](https://github.com/JamieMason/json-over-time/commit/7eef412608a3b9882f57417e4747f3dc8098de6c))
* **bench:** exercise selection across nested keys and skipped arrays ([afe4fe6](https://github.com/JamieMason/json-over-time/commit/afe4fe6eac4c08c6bd9db2727803b81df429103d))
* **bench:** isolate property selection and document fallback costs ([f44f432](https://github.com/JamieMason/json-over-time/commit/f44f432cb7c636f5ae9fc241004b2a4f1ab6993d))
* **bench:** measure callback and Web Stream delivery end to end ([dbbd757](https://github.com/JamieMason/json-over-time/commit/dbbd75720da21ab5a9c04ace0e8afecbf15172e4))
* **bench:** measure split records and selected or skipped string fields ([0946210](https://github.com/JamieMason/json-over-time/commit/09462101fba6ce36c8a24fae0668a6af9f60c568))
* **bench:** measure UTF-8 chunk boundaries across equal-size records ([911b31d](https://github.com/JamieMason/json-over-time/commit/911b31d2f915c143f14c54302378faa1a7fb7f88))
* **core:** parse json chunks and emit values with paths ([8753baa](https://github.com/JamieMason/json-over-time/commit/8753baa5278d834914642c5817d81226a263c1ec))
* **core:** remove legacy parsers and require selectors ([f2489d1](https://github.com/JamieMason/json-over-time/commit/f2489d1ebd42a51de9e320d90597ac94547c9537))
* **core:** replace EACH with '*' in array selectors ([548953c](https://github.com/JamieMason/json-over-time/commit/548953c14c1d140f30197bbf7c4e5abd8c26d0fc))
* **core:** select values without constructing paths ([b1c54a2](https://github.com/JamieMason/json-over-time/commit/b1c54a2863d8ea31fa87083e4556d5d7b1388910))
* **core:** stream selected JSON values with validated native batches ([89e62ed](https://github.com/JamieMason/json-over-time/commit/89e62ede7f4d074e56e239106c0bd8f0c36c0cf1))
* **select:** pick multiple properties in one streaming pass ([23e245e](https://github.com/JamieMason/json-over-time/commit/23e245eb614fa46411b9adbe0ea9c89ccad7e613))
* **streams:** coalesce ready input chunks after the first delivery ([4a79d88](https://github.com/JamieMason/json-over-time/commit/4a79d88f554d09cf57eaddf641109243020d79d7))
* **streams:** deliver raw values and reuse validated native batches ([9fbb411](https://github.com/JamieMason/json-over-time/commit/9fbb4115605ddec8586f490983d2f11612a0a3e1))
* **streams:** deliver selected events in bounded batches on demand ([aac26cf](https://github.com/JamieMason/json-over-time/commit/aac26cf0e45bb8a87dd9aee4ab9b7a09e241bcff))
* **streams:** stream matches on demand and propagate cancellation ([3a59251](https://github.com/JamieMason/json-over-time/commit/3a592514f4cefacb694b8857a0b6d2d38dbe9172))
* **streams:** stream values and paths from fetch responses ([16348aa](https://github.com/JamieMason/json-over-time/commit/16348aa11a2d5e9d3455b052c7cf55727bcafa94))

### Bug Fixes

* **parser:** preserve leading U+FEFF in JSON strings and keys ([e341e4b](https://github.com/JamieMason/json-over-time/commit/e341e4bfc178d683b097416d57823887705139db))
* **types:** let consumers export inferred pick selectors in declarations ([b6d3549](https://github.com/JamieMason/json-over-time/commit/b6d35496b826e5a673b827935ae390134eba7aab))

### Performance Improvements

* **core:** adapt string caching to repeated values ([9451c0e](https://github.com/JamieMason/json-over-time/commit/9451c0efd9691996ffd83bb8dabc7dd08973a890))
* **core:** decode short numbers directly from ascii bytes ([026c214](https://github.com/JamieMason/json-over-time/commit/026c21492c196589784fd076c81cc8996fb9eda0))
* **core:** reuse decoded object keys ([8d22f0d](https://github.com/JamieMason/json-over-time/commit/8d22f0d5db0e6ede5cc7ba4d815a22f728261b8a))
* **core:** skip paths for listeners that only use values ([fb8cdee](https://github.com/JamieMason/json-over-time/commit/fb8cdeeddc518b1e8c12492c02f6becb6686fc84))
* **select:** batch complete primitive runs in short windows ([5094a05](https://github.com/JamieMason/json-over-time/commit/5094a051940638fabc5fb88d4f3a3b2a7cfa5157))
* **select:** compare literal keys in place and reuse validated keywords ([e53ab03](https://github.com/JamieMason/json-over-time/commit/e53ab03537f948e9c639dbba666a5145e5a695e3))
* **select:** count property names with colons and skip indentation runs ([650d091](https://github.com/JamieMason/json-over-time/commit/650d09108a6945c751be4dcaa20098e52ab19492))
* **select:** decode tiny UTF-8 fragments inline and skip empty scans ([a809f52](https://github.com/JamieMason/json-over-time/commit/a809f5209cb9fc2e48167bd2b0f6a4b3d21c7787))
* **select:** delay fragment arrays for values crossing a few windows ([bdc9f90](https://github.com/JamieMason/json-over-time/commit/bdc9f900130c4fa439a903bfed637da7dba3839b))
* **select:** distinguish nested array boundaries with a longer bracket hint ([58f2684](https://github.com/JamieMason/json-over-time/commit/58f2684c4458eca5f6dbf397a70e831454cb5a9a))
* **select:** locate selected string boundaries with the container scanner ([a457647](https://github.com/JamieMason/json-over-time/commit/a457647df93de9581e3f5fa1a525f022b6e6043c))
* **select:** retry native batches after occasional duplicate or nested keys ([117190d](https://github.com/JamieMason/json-over-time/commit/117190d023abf4f038e73bf3d73ca8a47c5f28e4))
* **select:** scan digit runs and convert validated numbers directly ([1f9a5f2](https://github.com/JamieMason/json-over-time/commit/1f9a5f2a3664ebdddbc310b257e062161fe8ee3f))
* **select:** scan selected containers by quote and resume split rows in native batches ([ecfe387](https://github.com/JamieMason/json-over-time/commit/ecfe3874a1ed689abdfdb454fd3fd601bebd088f))
* **select:** search resumed keys and skipped strings for special characters ([bda66f7](https://github.com/JamieMason/json-over-time/commit/bda66f7a0c83b780c020e3474d2838c3dfd3194c))
* **select:** specialize property lookups for small picks ([e2620f2](https://github.com/JamieMason/json-over-time/commit/e2620f278b543b9fda3831a3bf071179e97a48a8))
* **select:** validate runs of primitive items in skipped arrays ([7357029](https://github.com/JamieMason/json-over-time/commit/7357029cf14a54b59cb4e9101c605ee789597999))
* **streams:** adapt window sizes to match density under a configurable ceiling ([ce8f56f](https://github.com/JamieMason/json-over-time/commit/ce8f56f064a58d6686d702ff812719b1395e178f))
