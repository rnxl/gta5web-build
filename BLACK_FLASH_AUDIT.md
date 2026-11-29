# Black-frame investigation — November 29, 2026

This change targets the pinned `d045dd0637` browser build. It fixes reachable
faults in the JavaScript renderer, file worker and page lifecycle. It does not
establish that every cause of a black screen in the compiled game, browser,
graphics driver or operating system has been eliminated.

The [shader and physical-display follow-up](SHADERS_AND_DISPLAY.md) repairs both
missing MSAA compute shaders and records the later whole-PC blackout report.
The GPU image recorder does not measure physical-screen blackouts.

The reported `wasm mem malloc arena 2397 mb` line is an allocator counter.
It is not an allocation-failure message. The downloaded engine uses memory64,
starts with 3 GiB of linear memory and has a growth path. Cache reclamation can
release file-cache references and completely free GPU arenas; it cannot safely
discard arbitrary live game objects or shrink the engine's linear memory.

## Changes and failure coverage

| Failure path found in the pinned/adapted source | Change |
| --- | --- |
| A draw is acknowledged and discarded while its render pipeline is compiling | Wait for that pipeline, refresh WASM views, then execute the same draw before advancing the command ring. Ready draws remain synchronous. |
| The old presentation guard allows incomplete frames after 750 ms or when the pending-pipeline count reaches zero after failure | Replace it in the generated worker with complete-frame validation and an explicit stalled/fault state. No timeout admits a known invalid candidate. |
| An invalid or missing back buffer reaches a canvas clear/present operation | Render into a bounded candidate texture, validate scene work, then publish it. Keep the prior complete texture for recovery. |
| Canvas configuration or backing-size writes clear its drawing buffer | Configure only for a real render-size change. Page resizing changes CSS. Validate deterministic setup before touching the surface and restore history after recoverable publication failure. |
| Shader HTTP failures, missing packs or an invalid index are silently cached as unavailable data | Use bounded fetch retries and timeouts, reset a failed index promise, and report unavailable shader sources. |
| GPU loss/OOM or command-loop rejection is logged while rendering continues or producers wait forever | Publish a fatal health state, stop accepting graphics commands, mark/drain the failed ring, and provide explicit recovery. |
| Fence/query/readback promise rejection leaves native completion state unsignaled | Set completion state on failure, report the failed operation and require recovery where results cannot be trusted. |
| A destroyed query remains reachable by a delayed callback | Retire it and remove it from the query registry; late completions cannot write a recycled native slot. |
| Query exhaustion reports zero visibility for geometry that was never measured | Use conservative visibility for an exhausted query and report the capacity issue. |
| Unaligned/interior partial uploads fail WebGPU alignment rules or zero neighboring bytes | Keep aligned bulk writes fast; use bounded GPU word patches for partial edges and preserve neighboring bytes. |
| Owned depth/stencil proxies, UAV counters and scratch resources outlive their owner | Release owned resources and bound reusable staging storage. Retire resources after recorded work is submitted. |
| A newly grown shared memory destination is outside a worker's stale typed-array view | Synchronize using the correct memory64 ABI and refresh destination views after asynchronous reads and before native completion writes. |
| Wrong/short HTTP ranges are accepted as complete asset blocks | Validate status, offsets, total size and exact body length. Retry incomplete transfers and reject corrupt data before caching it. |
| A range request or streaming response never finishes | Bound header/body waits, cancel failed reads and expose an actionable I/O fault. |
| Speculative reads occupy every transfer slot ahead of an urgent streaming request | Reserve demand capacity and promote queued hints when a demand read joins them. |
| A tab's progress or shutdown message reaches another running game | Give upstream progress, I/O shutdown, FPS and debug channels a private session name, including engine-worker fallback messages. |
| Loader/I/O/renderer errors and startup stalls leave a blank or frozen page without an explanation | Show a fault panel, release held controls, and provide Reload, Smooth recovery and a local diagnostic download. Observe actual startup/frame advancement rather than mixer log activity. |
| Repeated per-flush arena scans and unbounded cached staging resources add pressure | Throttle idle retirement scans and bound staging-cache bytes, age and per-size reuse. |

Deliberate mission fades and complete black images remain valid frames. The
implementation never decides whether a frame is valid by its brightness.

The presentation history is bounded to two RGBA8 frame textures, with a
32 MiB budget. At 1280×720 it occupies about 7 MiB. The file cache remains
bounded and idle entries expire; active readers keep their own references.

## Verification and practical limits

The final regression run passed **197 checks: 137 Node and 60 Python**. All
5,954 downloaded source files passed a fresh SHA-256 check; the adapted WASM
passed WABT validation, and 20 runtime scripts passed syntax checks. A separate
consistency test verifies that the prepared package contains the current
generated workers and helper files. The recorded result is
[verification/black-flash-result.json](verification/black-flash-result.json).

Automated tests cover the generated command dispatcher, shader compilation
wait/rejection, GPU completion failures, resource cleanup, range corruption,
timeouts, memory-view refresh, demand scheduling, session isolation and page
fault handling. Tests against VM/fake browser objects verify control flow;
they are not browser gameplay evidence.

[verification/gpu-frame-retention.json](verification/gpu-frame-retention.json)
records additional tests using **Dawn WebGPU on the Intel Iris Xe D3D12 adapter**.
Actual texture readbacks verify image orientation, valid frame publication,
100 frames without needless surface reconfiguration, retention after a missing
target, a real scoped GPU validation failure, recovery, intentional black
frames, bounded history, resizing and actual device destruction. The surface
in that harness is a GPU texture, not an HTML canvas. Reproduce it with:

```powershell
npm install --prefix work/gpu-verification --ignore-scripts --no-audit --no-fund --save-exact webgpu@0.6.2
node verify_gpu_frames.cjs
```

The same harness extracts the actual generated worker's buffer functions and
checks **96 partial uploads and 87 copies** against GPU byte readbacks, including
overlapping copies in both directions across its 1 MiB chunk boundary. No GPU
validation errors occurred in those buffer cases.

This optional verification dependency is isolated under ignored `work/` and is
not required to run the game. Dawn's Node module provides GPU textures without
browser canvas integration. [Dawn Node documentation](https://dawn.googlesource.com/dawn/+/refs/heads/main/src/dawn/node/README.md)

These cases remain outside the evidence achieved in this change:

- The initial pass lacked a controlled driving capture. A later browser pass
  recorded 198 seconds / 8,961 GPU images with no near-black samples, but the
  player reported the entire PC display going black. The physical-display issue
  remains a separate acceptance check; see the follow-up above.
- A lost GPU device cannot be transparently recreated with the original
  engine's live resource state. Fatal faults require an explicit reload.
  History textures cannot guarantee browser canvas retention across a driver
  reset; WebGPU makes last-image fallback after device loss optional.
  [WebGPU canvas lifecycle specification](https://www.w3.org/TR/2026/CRD-webgpu-20260109/)
- The two formerly missing `tiled_lightingMS` / `DepthDownsampleCS_A` and `_B`
  programs are now repaired from exact original bytecode, preserving group
  barriers. Forty native GPU cases verify both resource variants. Other
  unsupported stages and skipped effects remain explicit diagnostic counters.
- The engine's C/C++ source is absent. Native allocation leaks, script-controlled
  fades, internal streaming eviction, driver bugs and arbitrary OS resource
  exhaustion have not received a source-level fix here. The previously observed
  four-core startup mutex stall is mitigated by the existing two-core default
  and a progress watchdog; its native cause is not established.
- No sustained gameplay FPS, memory plateau or before/after driving benchmark
  is claimed. Use `?diagnostics=1` for fault-injection controls and the local
  report; the ordinary launch hides those controls.

## Branch policy

New work goes to `pre-release`. `release` retains the last accepted snapshot
until the candidate has been accepted. The Codex branches and `main` were removed
after verifying that their commits are preserved. GitHub's default is `release`;
the two remaining branches are `pre-release` and `release`.
