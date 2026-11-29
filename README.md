# GTA5Web archive — local launcher

Public build tools and contributions: [rnxl/gta5web-build](https://github.com/rnxl/gta5web-build).
Website: [gta2web.pages.dev](https://gta2web.pages.dev). Deployment configuration is maintained
in the private website repository. See [CONTRIBUTING.md](CONTRIBUTING.md) and
[CLOUDFLARE.md](CLOUDFLARE.md) for the build and hosting workflow.

## Standalone WASM build

The direct-build workflow downloads the current engine and complete asset set
into `standalone/` and adapts it for static hosting. The completed package runs
without the Python proxy or a connection to playgta5.com. See
[STANDALONE.md](STANDALONE.md) for preparation, launch and verification commands.
After preparation, run **Launch-WASM.cmd**. The complete pinned download and
GTA V Sandbox rendering/movement were verified on November 28, 2026.
For a muted launch in a separate Edge window, run **Play-Muted.cmd**. It reuses
the localhost host and preserves the game's mute preference across reloads.
The standalone launcher now loads automatically into Story Mode on first use
and remembers the last selected mode. Story Mode and Sandbox are available in
the top menu. Click the game once to capture the mouse; Escape releases it.
The donation prompt is removed from the generated game page.
**Mod menu** (Insert) now provides direct engine mods: $2 billion wallets and
money lock, model-based vehicle spawning, character/animal morphs, a pigeon
gun and Story business/storage ownership. Performance profiles use bounded caches with idle reclamation and live
memory counters. **Skip intro · Free Roam** bypasses missions by loading
Sandbox. See [MODS.md](MODS.md) for compatibility, verification limits and the
runtime refresh command.
Rendering and streaming fault fixes are developed on **pre-release**;
**release** retains the last accepted snapshot. See
[BLACK_FLASH_AUDIT.md](BLACK_FLASH_AUDIT.md) for the failure paths addressed,
GPU verification, diagnostic controls and remaining gameplay checks.
Both missing MSAA shaders are repaired; the later whole-PC display blackout is
tracked separately in [SHADERS_AND_DISPLAY.md](SHADERS_AND_DISPLAY.md).
The November 29 map-streaming follow-up raises the minimum native streaming
setting to 512 MiB, adds bounded shader prewarming and records two long driving
checks. See [WORLD_STREAMING.md](WORLD_STREAMING.md) for measurements and limits.
The instructions below describe the earlier live-proxy and archival launcher.

**Local/offline gameplay needs a separate snapshot.** This repository contains the JavaScript browser
runtime, Windows Python runtime, manifests and a local server. The compiled
`game.wasm` engine, game assets, shader packs, audio worklet and title files are
absent. No engine C/C++ source or build recipe is included that could recreate
the missing WebAssembly binary.

A fresh clone in local mode opens a setup page with a current file inventory instead of a 404
or an endless loading screen. This is an archival V1 snapshot for build
`8b0b5899ed`; it is not a self-contained playable release.

## Start on Windows

If you only have this repository, double-click **Launch-Online.cmd**. It starts
the local server in online mode and streams the current build from
**https://playgta5.com/**. The entire live build is forwarded together, so the
archived JavaScript is not mixed with the newer engine. The source site must
remain online; this does not create an offline copy. Multiplayer relay and
other WebSocket services are not proxied.

**GTA V Sandbox Mode was exercised in a real browser:** the city rendered and
holding W moved the player from the sidewalk into the road. This uses the live
site; it is not offline play. The first cold launch took about 12 minutes in this
test and encountered transient upstream failures before loading successfully.
See [VALIDATION.md](VALIDATION.md) for the exact evidence and remaining limits.

```powershell
.\Launch-Online.cmd
```

The online launcher opens the low-memory preset with two engine cores and
persistent cache disabled. This favors startup reliability over visual quality.
Use `Launch-Online.cmd --profile standard` to use the site's automatic settings.
The first launch streams hundreds of megabytes of game data and can take several
minutes on a slow upstream connection. Keep the server open while it loads.

For the archived snapshot or the missing-files setup page:

Double-click **Launch-Local.cmd**, or run:

```powershell
.\Launch-Local.cmd
```

The bundled Python starts a server at **http://localhost:8000/** and opens the
default browser. Keep the launcher running. Press Ctrl+C to stop the server.
No npm install or build step is needed.

PowerShell also has a launcher, using the bundled runtime first:

```powershell
.\Start-Local.ps1
```

If port 8000 is busy, pass `--port 8001` (or `--port 0` for a free port).
With an installed Python 3.11+, the server also runs on other operating systems:

```sh
python serve_local.py --open
```

## Supply the matching browser snapshot

The archive inventory lists **12,475 external files / 21,157,112,150 bytes**
after the seven control files provided by this checkout are excluded. The
missing engine itself is **63,201,802 bytes**. A manifest records filenames and
sizes; it does not contain the file contents. Ordinary retail GTA V files do
not replace the missing browser engine and prepared snapshot layout.

If you already have this snapshot, use this directory structure:

```text
gta5web/
  Launch-Local.cmd
  serve_local.py
  runtime/python.exe
  mirror/playgta5.com/
    b/8b0b5899ed/
      game.wasm
      audio-worklet.js
      shaders/...
      title/...
    data/...
```

Both `mirror` and `.mirror` are recognized. To keep an extracted snapshot on a
different drive, pass its folder; files are served in place without copying:

```powershell
.\Launch-Local.cmd --root "D:\snapshot\mirror\playgta5.com"
```

`--root` also accepts the parent mirror directory or an extracted bundle whose
`mirror/playgta5.com` contains the files. Alternatively set `GTA5WEB_ROOT`.
The matching JavaScript and control manifests are served from this checkout,
so launcher fixes do not require recopying scripts into the snapshot.

The setup page is always available at **http://localhost:8000/__local/setup**.
It checks file existence, sizes and the WASM signature, and lists missing or
incomplete files. Recheck after adding files. Once the full inventory passes,
the root URL serves the game page. The browser needs WebGPU, OffscreenCanvas,
shared memory and hardware acceleration; setup checks those capabilities too.

## Verification

Check the inventory without starting the server (exit code 1 means incomplete):

```powershell
.\runtime\python.exe serve_local.py --check
.\runtime\python.exe serve_local.py --check --root "D:\snapshot\mirror"
```

Run the server regression tests, which require no game files:

```powershell
.\runtime\python.exe -m unittest -q test_serve_local.py
node --test test_loader.cjs
```

These tests use tiny fixtures. They exercise setup routing, script routing,
isolation headers, WASM MIME type, byte ranges, plain/gzip batch I/O and failure
handling. They do **not** execute the GTA engine or establish working gameplay.

With a complete snapshot, `runtime\python.exe verify_snapshot.py --root "D:\snapshot"`
adds selected hash checks and HTTP checks. Files under `snapshot/` contain
historical reports from the original archival machine; they are not evidence
that this checkout currently has the game assets or has passed gameplay tests.

## Archive credits and research

This repository preserves the original V1 client from playgta5.com. The original
README credited Sebas Furbastian / [@SebasKitten](https://t.me/SebasKitten) for
scraping it, and pointed to [SebasKitten/Grand-V](https://github.com/SebasKitten/Grand-V)
for V2. Those references do not establish current availability or compatibility.

The historical [asset investigation](INVESTIGATION.md) and
[engine investigation](ENGINE_INVESTIGATION.md) describe the original snapshot.
The original community links were [Telegram](https://t.me/reGRANDTA) and
[Discord](https://discord.gg/MzFABxxSq7).
