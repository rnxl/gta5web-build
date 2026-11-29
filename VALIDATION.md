# Validation — November 28, 2026

## Exercised successfully

- Bundled Windows Python 3.12 starts the local server without installation.
- Fresh-clone setup page loaded in a real browser at `http://localhost:8000/`.
- Recheck button refreshed the current file inventory.
- Browser capability check found cross-origin isolation, shared memory,
  OffscreenCanvas and a WebGPU adapter.
- 23 Python regression tests passed using temporary fixtures. They cover
  snapshot detection, setup/game routing, live-mode forwarding with mocked
  upstream responses, headers, WASM MIME type, ranges, plain/gzip batch I/O,
  malformed requests and path containment.
- 6 Node worker tests passed with a simulated worker environment, covering
  startup ordering and visible download/worker/import failure reporting.
- The inline modules in `homepage.html` and `setup.html` passed Node syntax checks.

These are server, setup and simulated worker checks. They do not execute the
missing archived engine. The separate real-browser evidence below establishes
the online-mode result.

## Current checkout inventory

- Archived build: `8b0b5899ed`.
- Archived inventory: 12,482 files.
- Seven control files are supplied by the checkout.
- Missing external files: **12,475 / 21,157,112,150 bytes**.
- Missing engine: `b/8b0b5899ed/game.wasm` (expected 63,201,802 bytes).
- Game data, shader files/packs, audio worklet and title assets are also absent.
- No C/C++ engine source or build configuration exists in this repository to
  generate the missing engine from its JavaScript wrapper.

## Live-source browser result — exercised

The supplied source, `https://playgta5.com/`, loaded its current page and a
loader URL under build `d045dd0637`. This differs from the archived build.
The initial direct launch stalled at engine startup; the local online route
subsequently completed a GTA V Sandbox launch.

An initial local online request returned the upstream's **HTTP 522**.
Separate HTTP requests for the live manifest and supporting scripts returned
403 or timed out. Subsequent requests using the browser's headers succeeded:
the local online route loaded the current engine, manifest, shaders and game
data. The low-memory/two-core/no-persistent-cache launch passed archive mounting,
streamed at least 886 MB before the loading screen cleared, and rendered the city.
Two W-key holds (1.2 seconds and 2 seconds) moved the player along the sidewalk
and into the road. Screenshots showed the changed player/camera position and
rendered roads, buildings, minimap and character. The in-game counter reported
roughly 51–63 FPS in the small browser viewport used for this test; this is not
a full-resolution performance benchmark. Audio was not independently assessed.

The successful browser URL was
`http://localhost:8001/?low=1&cores=2&nocache=1&console=1`.
The launcher now opens the same low-memory/two-core/no-persistent-cache profile
without verbose console output. The first cold launch took about 12 minutes in
this session, including upstream delays. The server and browser remained open
with the running game at completion.

A request to the archived WASM URL returned a WebAssembly
header, but the entire binary and its hash were not validated. That header
does not establish that the matching archived snapshot remains available.

Online mode keeps the current remote page, engine and assets together. It
does not fill or validate the offline archive, bypass upstream errors, or
proxy multiplayer WebSocket services. Sandbox rendering and forward movement
were exercised. Story Mode, missions, vehicles, multiplayer, save/load and audio
were not independently tested. Offline gameplay still requires the complete
matching snapshot; online gameplay depends on the live source remaining available.

Reports elsewhere in `snapshot/` are historical records from the original
archival machine, not results from this checkout.
