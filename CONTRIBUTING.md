# Improving GTA5Web

The public development repository is [rnxl/gta5web-build](https://github.com/rnxl/gta5web-build).
The deployed website is [gta2web.pages.dev](https://gta2web.pages.dev). Website configuration lives in a separate private repository.

Use `pre-release` for fixes and pull requests. `release` retains the accepted snapshot.
Keep generated game data, browser profiles, saves, credentials and local diagnostics out of Git.

Python 3.11+ and a current Node.js installation run the build tools and checks:

```powershell
python prepare_standalone.py --workers 24
python verify_standalone.py
node play-muted.cjs
```

The game engine's C/C++ source is unavailable. This repository contains browser runtime
adaptations, native binding tools, shader repairs, tests, pinned inventories and packaging
instructions. The approximately 24 GB of separate game files and generated WASM are not
Git source files. Preserve third-party notices; this project does not grant new rights to
the underlying engine, game content or vendor runtime.

Before submitting a change:

```powershell
$checks = @(Get-ChildItem -File -Filter 'test_*.cjs' | ForEach-Object { $_.Name })
node --test --test-concurrency=1 @checks
python -m unittest discover -p 'test_*.py'
```

Some integration checks require the complete pinned package and explicitly skip when it
is absent. Report those skips. Tests using native Dawn require that optional GPU runtime.
For streaming/render changes, exercise movement into new areas and return to earlier
ones; a loading screen or stationary screenshot does not establish map stability.
Keep sound muted during automated browser verification.

`python build_pages.py --output pages-dist` packages an already prepared build for Pages.
Large files become content-addressed chunks of at most 20 MiB. The service worker serves
their original URLs and exact byte ranges on the same origin, without reconstructing
whole game archives in memory. `--prepare` downloads the pinned package first for a clean
build host. See [CLOUDFLARE.md](CLOUDFLARE.md) for deployment details.
