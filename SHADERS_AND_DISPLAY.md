# MSAA repairs and physical-display investigation

The two missing `tiled_lightingMS` compute shaders are repaired. GitHub now has
only `pre-release` and `release`, and `release` is the default branch.

Later in this session, the player reported that restarting the PC resolved the
whole-screen blackouts. The subsequent disappearing-map investigation and long
browser traversal results are in [WORLD_STREAMING.md](WORLD_STREAMING.md).
The earlier measurements below retain their original acceptance limits.

**Physical-screen blackouts are a separate acceptance check.** During browser
testing, the GPU recorder measured no near-black published images, but the
player reported the entire PC display going black. That report takes precedence
over treating the GPU measurements as evidence of a stable physical display.

## Exact shader repairs

`DepthDownsampleCS_A` (`0930ebb7e92e9acc`) and `DepthDownsampleCS_B`
(`14244e342d38c1bc`) were recovered from the original pinned
`win32_40/tiled_lightingMS.fxc` at byte offsets 68,906 and 74,984. Their complete
DXBC blobs match the engine's FNV identities. The existing translator had lost
the loop's uniform dependency through mutable registers; the replacement keeps
the original 67-instruction reduction and every group barrier.

The worker also selects a real multisampled-depth input for depth resources,
instead of passing them through a single-sample float proxy. Depth and float
variants have separate compute-pipeline cache keys.

The pinned source index and shader packs remain unchanged. A derived index and
the two replacement sources live under `runtime/shaders/`. Original packs and
ordinary shader fallbacks retain their pinned URLs. Package verification checks
the original index identity and each generated shader's size and SHA-256.

- [Bytecode identities and instruction mapping](shader_overrides/provenance.json)
- [WGSL template](shader_overrides/depth_downsample_ms.wgsl.in)
- [Native GPU results](verification/ms-depth-shaders.json): 40 cases, 320 output
  tiles and 1,280 float components matched an interpreter of the original
  instructions, covering both shader variants and both depth resource types.

## Browser findings

The first real browser launch exposed an I/O retry bug: calling native worker
`fetch` as a property of the options object supplied the wrong receiver. The
I/O and shader helpers now preserve the global receiver. Focused regression
tests cover that behavior. The launcher also waits for file-adapter activation
when it updates the service worker.

The Balanced driving pass loaded the city, streamed an Adder, entered its driver
seat and applied sustained forward, reverse and steering input. Native player
coordinates recorded roughly 328 metres across the maneuvers. The 198-second
recording sampled all 8,961 published images: zero near-black images, sequence
gaps, dropped samples or failed samples. The runtime reported no GPU/I/O faults.
Collisions limited the route; this is not a large-map streaming benchmark.

These measurements cover the game's validated GPU image. They exclude the
browser compositor, Codex preview presentation, display driver and physical
panel. They do **not** establish that the reported whole-screen flashes stopped.

- [Published-image recording](verification/driving-balanced-frames.json)
- [Native movement and runtime report](verification/driving-balanced-motion.json)
- [Original browser startup fault](verification/browser-startup-fetch-fault.json)

Diagnostics also provide an optional nearest-road Adder spawn, using the exact
recovered native node query and heading. Ordinary mod-menu spawning is unchanged.
The road query and native ABI pass CPU/WASM witness tests; open-road browser
testing follows the physical-display check.

## Display sleep

Read-only Windows diagnostics found an idle-timeout Modern Standby transition
and a subsequent mouse wake during this work. The machine was on battery with
a 240-second display timeout. No matching display-driver reset, compositor crash
or live-kernel event was found in the reviewed three-hour event-log window.
An empty error search does not exclude every graphics or panel fault.

The page now offers **Keep screen awake while playing**. It requests the browser's
screen wake lock while visible, including loading; it releases on hiding or
closing the page. The preference is remembered locally. Rejections and system
releases remain visible and do not stop game input. Requests and retries are
bounded. This uses the [Screen Wake Lock API](https://www.w3.org/TR/screen-wake-lock/)
and changes no Windows power-plan, registry or driver settings.

`screen-test.html` provides a static, game-free check with the same wake-lock
control and a visible observation timer. A held browser sentinel verifies API
acquisition; physical-display stability requires observation over the timeout
interval. This avoids confusing a valid GPU frame with a stable PC display.

## Verification

The current integrated code passes **246 regression checks: 175 Node and 71
Python**. The fresh full SHA-256 check verifies all 5,954 downloaded source files,
the derived shader manifest and the new native WASM adapter. The adapted WASM
also passes WABT validation. See
[package verification](verification/shader-followup-package-integrity.json).

GPU stress testing was stopped after the whole-screen clarification. Native
shader and recorder GPU results above were collected before that stop. The
game-free wake-lock observation and subsequent driving result must be reported
separately; no universal physical-display fix is claimed from unit tests.

The game-free page reached 324 visible seconds with the wake-lock sentinel held.
A subsequent six-minute Windows event-log review found no new standby entry,
wake event or display-driver reset. The player's physical-screen observation
remains pending, so this is not recorded as a resolved physical blackout.
