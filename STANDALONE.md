# Standalone browser WebAssembly package

This workflow takes the current public build directly from playgta5.com, pins
its build identifier and manifest, and downloads the engine and assets to
`standalone/`. Runtime requests are served from this local/static package.
There is no Python proxy and no dependency on the upstream site during play.

The latest map, performance and mute changes are documented in
[WORLD_STREAMING.md](WORLD_STREAMING.md). **Play-Muted.cmd** launches the prepared
package in Edge with Smooth and persistent mute enabled. The earlier validation
notes below retain their original dates and scopes.

The engine is already WebAssembly. Its original download is preserved byte for
byte with a SHA-256 inventory. Preparation also generates a separate, pinned
WASM adapter for typed native mod calls, plus a binding/hash report. JavaScript
remains necessary to connect WebAssembly to
browser workers, WebGPU, audio, input and storage. The result is a standalone
WASM browser application, not a JavaScript-free or single-file executable.

## Prepare the package

From this checkout, on Windows:

```powershell
.\runtime\python.exe prepare_standalone.py --workers 64
.\runtime\python.exe verify_standalone.py
```

Python is used for downloading and verification only. It is not needed to play
or deploy the completed package. Downloads resume from verified records and
partial transfers. The completed pinned download contains **5,954 source files /
24,187,817,784 bytes**, including the engine, shader metadata and title resources.
The generated folder is excluded from Git.

`source-lock.json` pins the build and manifest version. Subsequent runs resume
that same snapshot. `download-records.jsonl` and `file-integrity.json` record
the actual downloaded bytes and hashes. `package-state.json` stays incomplete
until the full task list succeeds. `verify_standalone.py` rechecks all listed
files and hashes without contacting the source site.

Two non-final HTML documentation files have stale source-manifest lengths and
host-injected markup. Their actual source bytes and original length claims are
recorded explicitly; the local manifest uses their actual lengths. This
exception does not apply to engine binaries or game archives.

## Run from static files

From the checkout, double-click **Launch-WASM.cmd**, or use the package's own
launcher:

```powershell
cd standalone
.\Start-Static.cmd
```

The optional launcher needs Node.js and opens `http://localhost:8080/`. Its
server only reads local files and handles standard HTTP byte ranges; it makes
no upstream requests and implements no game API. Keep it open while playing.
The game runs in the browser's WASM engine.
If the default port is busy, `Start-Static.cmd 8081` chooses another one.

The page loads automatically with no Start button. Story Mode is the first-use
default; subsequent launches remember your last choice. The top **Story Mode**
and **Sandbox** links switch modes and immediately load the selected game.
`?mode=story` or `?mode=sandbox` overrides the saved choice.

Click the loaded game once to capture the mouse. Escape releases the cursor
and sends the native pause key. The browser requires this user gesture for
pointer lock; loading itself needs no click. Use a separate browser tab if an
embedded preview rejects capture. Native PC key codes, mouse-button ordering,
relative mouse movement and wheel input go to the engine. Held controls are
cleared on focus loss. The upstream XMR donation prompt is removed.

**Keep screen awake while playing** requests a browser screen wake lock while
the page is visible. Its status shows whether the request is held or unavailable.
Hiding or closing the page releases it. This leaves Windows power settings
unchanged. [SHADERS_AND_DISPLAY.md](SHADERS_AND_DISPLAY.md) distinguishes GPU
image verification from the reported physical-screen blackouts.

**Mod menu**, or **Insert**, opens Browser Trainer with direct money, vehicle,
morph and pigeon-gun mods, classic cheats and Balanced / Smooth / Quality
profiles. Idle file reads expire and fully free GPU arenas are reclaimed after
submission. The renderer briefly holds
incomplete shader frames and the batch adapter reads local ranges in parallel.
The pre-release renderer now waits for pending shader draws and validates a
bounded candidate frame before publishing it. GPU/I/O faults have an explicit
recovery panel and downloadable diagnostics. See
[BLACK_FLASH_AUDIT.md](BLACK_FLASH_AUDIT.md) for the source audit and the exact
verification limits. Add `?diagnostics=1` to expose fault-injection controls.
**Skip intro · Free Roam** loads the city without missions. Story continuation
after Prologue and a full YimMenu port remain unresolved; details are in
[MODS.md](MODS.md).

To update an already downloaded package without downloading its assets again:

```powershell
.\runtime\python.exe prepare_standalone.py --refresh-runtime
```

Alternatively deploy the completed folder at the root of any HTTPS static
host that supports byte ranges and the `application/wasm` MIME type. `_headers`
supplies isolation headers for compatible static hosts. The browser service
worker can also add isolation headers itself; this path was exercised on a
plain static host with no isolation headers.

Opening `index.html` via `file://` cannot supply the required service worker
and shared-memory isolation. Localhost or HTTPS is required, even when the
computer has no internet connection.

## Browser adaptation

- `play.html` is the captured upstream page with small, explicit host changes:
  keep the standalone service worker, remove the external analytics script,
  disable the live rendezvous, hide the Multiplayer entry and remove the
  donation message. The original `source-page.html` is retained for provenance.
- `game-controls.js` replaces the upstream input handler while preserving its
  shared-memory input layout and native PC bindings. It requests raw pointer
  input when supported, falls back to normal pointer lock, and reports failed
  capture. `game-shell.js` supplies the mode switch and capture hint.
- The existing Emscripten engine, worker scripts, WebGPU renderer and audio
  worklet come directly from the pinned build.
- `standalone-sw.js` implements batch file reads locally in the browser,
  including split archives and EOF handling. A normal static host does not
  need to implement POST APIs or gzip batch generation.
- Foreign-origin fetch requests are rejected. The adapter's local diagnostic
  endpoint is `/standalone-status.json`.
- The launcher defaults to Balanced with low graphics, a fixed render buffer,
  two engine cores and no duplicate persistent asset cache. First launches on
  browsers reporting at most 4 GiB choose Smooth at 960×540 / 30 FPS. Explicit
  and saved presets retain priority. Native streaming settings have a 512 MiB
  minimum, including older URLs requesting 384 MiB. Balanced uses a 128 MiB
  file cache; Smooth uses 96 MiB. Save data uses IndexedDB
  userdata implementation.

Multiplayer requires a separate network service and is disabled in this
standalone package. This workflow does not reconstruct unpublished C/C++ engine
source or compile a different GTA executable.

## Verification

```powershell
.\runtime\python.exe -m unittest -q test_prepare_standalone.py test_verify_standalone.py
node --test test_game_controls.cjs test_game_performance.cjs test_standalone.cjs test_static_host.cjs
```

The tests exercise native input forwarding, capture lifecycle and failure,
automatic mode loading, download integrity, strict archive size checks, range I/O,
split-file boundaries, batch semantics, isolation, foreign-network blocking and
the absence of a batch API on the static server. They do not establish game
playability. Real-browser evidence is in
[verification/standalone-result.json](verification/standalone-result.json) and
[the gameplay capture](verification/standalone-gameplay.jpg). The input and
automatic Story Mode follow-up is recorded in
[verification/controls-result.json](verification/controls-result.json) and
[the opening mission capture](verification/controls-storymode.jpg).

## Verified result — November 28, 2026

- Pinned build `d045dd0637`, manifest `1792563596-5876`.
- Direct `game.wasm`: 63,920,645 bytes, 96 imports and 22 exports. Node validated
  and compiled the module. SHA-256:
  `c6445914eec76d7c63fe3893ce8e319a9af623a52cb0862cb30989274d4b26c9`.
- All 5,954 downloaded files passed a fresh SHA-256 check; no missing, changed
  or unrecorded source files remained.
- 10 Python tests and 31 Node unit/HTTP tests passed after the control changes.
- A real browser exercised shared memory, service-worker isolation and batch
  reads on a plain static host with no isolation headers and no batch API.
- The complete game then ran from the same kind of plain static host at
  `http://localhost:8080/`. GTA V Sandbox rendered the world; holding S and A
  moved the player backward and sideways, with changed player/camera positions
  visible in screenshots.
- The service worker recorded 6,477 local requests and zero foreign-origin
  fetch attempts at the observation point. Foreign fetch forwarding is disabled.
- The counter showed about 60 FPS in the small browser viewport used for this
  check; this is not a full-resolution performance benchmark.

**Evidence rung: exercised** for GTA V Sandbox rendering and movement from
local files, automatic first-use Story Mode launch, the rendered opening
mission, and the Story Mode-to-Sandbox link. Native input memory and pointer
capture behavior pass automated tests. The embedded preview rejected actual
pointer lock, so real captured-mouse gameplay is not yet verified. Desktop
browser automation could read the existing Chromium window but keyboard
navigation did not take effect. Full mission progression, vehicles, save/load,
the GTA VI test map and subjective audio were not separately exercised.
Multiplayer is disabled.

## November 29 performance and trainer follow-up

All **56 checks** passed: 44 Node input, presentation, profile, I/O and HTTP
tests, plus 12 Python checks. A real browser exercised the explicit Free Roam
bypass, native five-minute invincibility, a Comet spawn, vehicle entry and a
short drive. The shader-frame hold counter increased from 139 before entering
the vehicle to 176 after driving. These counters include startup; they do not
measure eliminated black frames or an FPS improvement.

The tested profile was Smooth at 960×540 with a 30 FPS target, four engine
cores and a 768 MB resource budget. There was no continuous frame capture or
before/after performance benchmark. Full YimMenu compatibility and Story
continuation after Prologue remain unresolved. See
[the report](verification/performance-mods-result.json),
[the native spawn capture](verification/trainer-comet.jpg), and
[the trainer menu](verification/trainer-menu.jpg).
