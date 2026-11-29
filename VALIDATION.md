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
missing archived engine or establish a playable game.

## Current checkout inventory

- Archived build: `8b0b5899ed`.
- Archived inventory: 12,482 files.
- Seven control files are supplied by the checkout.
- Missing external files: **12,475 / 21,157,112,150 bytes**.
- Missing engine: `b/8b0b5899ed/game.wasm` (expected 63,201,802 bytes).
- Game data, shader files/packs, audio worklet and title assets are also absent.
- No C/C++ engine source or build configuration exists in this repository to
  generate the missing engine from its JavaScript wrapper.

## Live-source browser attempt

The supplied source, `https://playgta5.com/`, loaded its current page and a
loader URL under build `d045dd0637`. This differs from the archived build.
Sandbox Mode → GTA V Map reached “Starting the engine” at 72%, then reported
no engine log line for 30 seconds. No playable world was observed.

The experimental local online route returned the upstream's **HTTP 522**.
Separate HTTP requests for the live manifest and supporting scripts returned
403 or timed out. Subsequent requests using the browser's headers succeeded:
the local online route loaded the current engine, manifest, shaders and game
data. The low-memory/two-core/no-persistent-cache launch passed archive mounting
and reached first-frame initialization, with more than 260 MB streamed. World
rendering and movement were not yet observed at this checkpoint.

A request to the archived WASM URL returned a WebAssembly
header, but the entire binary and its hash were not validated. That header
does not establish that the matching archived snapshot remains available.

Online mode keeps the current remote page, engine and assets together. It
does not fill or validate the offline archive, bypass upstream errors, or
proxy multiplayer WebSocket services. Successful gameplay remains blocked
by a complete matching offline snapshot or a working live source/runtime.

Reports elsewhere in `snapshot/` are historical records from the original
archival machine, not results from this checkout.
