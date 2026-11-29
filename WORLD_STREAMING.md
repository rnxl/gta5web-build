# Map streaming and low-end performance follow-up

The 384 MiB native streaming setting reproduced large missing road/map surfaces
while collision and dynamic objects remained. The generated runtime now enforces
a minimum setting of **512 MiB**, including old Smooth URLs. Two subsequent
traversals at that setting kept the observed world coherent: **10.5 minutes /
2.75 km** before prewarming and **15.5 minutes / 3.12 km** with the final candidate.
Both recorded zero renderer faults and zero asset-read failures.

This is an empirical configuration fix for the installed pinned build. The
engine's C/C++ streamer source is absent. No native eviction algorithm rewrite
or universal minimum across arbitrary game content is claimed.

## Run locally, muted

Run **Play-Muted.cmd**, or open
[the muted Smooth launch](http://localhost:8080/?profile=smooth&muted=1).
The launcher reuses the local server and prefers a separate Edge app window.
Its check-only mode does not open a window:

```powershell
node play-muted.cjs --check
```

The visible sound checkbox persists across reloads and Story/Sandbox changes.
The existing mixer and worklet continue normally through a zero-gain node.
This preserves audio-ring behavior while silencing output. Verification used
Edge's `--mute-audio` flag as well. Windows output was left muted.

## What changed

- Smooth retains 960×540 / 30 FPS, two engine cores and a 96 MiB file cache,
  with its native streaming setting raised to 512 MiB. Fresh sessions on
  browsers reporting at most 4 GiB choose Smooth. Explicit and saved presets
  retain priority, including Quality's 768 MiB setting.
- Low-profile shader prewarming selects at most 128 distinct recipes, with one
  speculative compilation at a time. Other profiles select at most 384.
  Demand compilation takes priority and still waits for required pipelines.
  There is no new draw-skipping or brightness-based frame acceptance path.
- Seed loading and IndexedDB loading run independently, with bounded waits and
  database cleanup. A blocked cache cannot indefinitely prevent a ready seed
  from being used. The earlier baseline did load its seed successfully; it
  deliberately selected zero prewarm recipes in low mode.
- Late GPU query completions cannot overwrite a newer issued sequence. Exact
  32-bit equality preserves wraparound. This separately confirmed race is not
  presented as the demonstrated cause of the missing map.
- Full native memory counters, including the four pool breakdowns, are parsed
  as telemetry. A manual allocator sample no longer permanently overrides newer
  observations. OOM and malformed/error suffixes remain errors.
- Diagnostic native route controls exercise original game pathfinding and
  vehicle physics. They are gated by `diagnostics=1` and never start during
  ordinary gameplay. Their exact native signatures and body hashes are checked.

## Measured performance

Hardware: Intel Core i5-1135G7, Intel Iris Xe / gen-12lp D3D12, **32 GiB RAM**,
Edge 158.0.4370.45. Both runs used isolated InPrivate profiles, Smooth, 960×540,
30 FPS target, two engine cores, 512 MiB native setting and 96 MiB I/O cache.

The table uses consecutive published-frame intervals from the **first 180
seconds** of each first recording segment, including traffic stops. These are
one before/after pair; live traffic, weather and AI path decisions vary.

| Metric | 512 MiB before prewarming | Final candidate |
| --- | ---: | ---: |
| Mean sampled FPS | 29.21 | 30.01 |
| Median frame time | 31.42 ms | 31.54 ms |
| p95 frame time | 37.75 ms | 36.25 ms |
| p99 frame time | 143.10 ms | 82.12 ms |
| Intervals over 100 ms | 75 | 47 |
| Intervals over 250 ms | 24 | 14 |
| Worst sampled interval | 951 ms | 1,524 ms |
| First walk started after page load | 63.94 s | 60.82 s |

The retained candidate reduces measured tail latency without raising the FPS
target or lowering render quality. Rare cold-compilation pauses remain; the
worst interval increased in this pair. More speculative compilation would
consume additional driver state and has not been justified by a measured
memory/performance tradeoff here. Actual low-RAM hardware was not benchmarked.

Native console measurements peaked at 2,353 MiB in use before prewarming and
2,357 MiB afterward. The final ten observed values remained between 2,347 and
2,357 MiB. These are native allocator observations, not total browser RAM or GPU
VRAM. The live WASM linear allocation remained 3,072 MiB. The `2397 MB` arena
message is not a demonstrated browser cap; aggressively shrinking the streaming
working set reproduced the visual failure.

The native pool report is distinct from the input setting: observed resource
virtual budgets grew to 576 MiB for input 384 and 768 MiB for input 512.
[Native settings provenance](verification/world-streaming-native-settings.json)
records the exact initialization and normalized LOD settings. `MaxLODScale=0`
maps to the normal effective cap 1.0, so that argument was preserved.

## Gameplay evidence and limits

The first run recorded 629 native position samples over 631 seconds and 2,753 m
of movement. The optimized run recorded 931 samples over 931 seconds and 3,119 m.
Distance excludes spawn jumps and transitions between test phases. Walking used
the real shared key block; long driving used the engine's original long-range
AI task, with recovery inputs exercising reverse and steering.

Positions demonstrate visits to 35 and 36 distinct 100 m cells, respectively,
with separate 10 m height layers. A revisit requires leaving, traveling over
300 m and re-entering after at least 60 seconds. The optimized run revisited an
earlier cell after **2,576 m / 755 seconds**. This tests return into an earlier
area after substantial travel rather than counting a stationary car as motion.

The AI driver had one blocked turn, which the harness recovered from and
skipped. Its optional final exact waypoint was not reached within the extra
five-minute allowance, so the harness reports that timeout. It still recorded
the preceding 15.5 minutes of travel, documented revisits and zero game runtime
faults. Exact completion of every planned AI waypoint is unverified.

Visual checks confirmed road surfaces, buildings, terrain and traffic in city
streets, Davis and underpasses. Published-image near-black counts alone do not
establish map completeness. Physical monitor output was not independently
measured; the player had reported the earlier PC-wide blackout resolved after
a restart.

![Missing map surfaces at the earlier 384 MiB setting](verification/world-void-384.png)

![Roads and surrounding world preserved on a later southbound traversal](verification/world-fixed-south.png)

![Underpass geometry preserved during the long 512 MiB traversal](verification/world-fixed-underpass.png)

![Optimized candidate traversing Davis with sound muted](verification/world-optimized-davis.png)

These images show separate observed scenes and are not a pixel-matched visual
comparison. Raw position paths, measured frame intervals, input hashes and
coverage limits are in
[world-streaming-performance.json](verification/world-streaming-performance.json).

## Regression and integrity checks

- 208 Node regression checks and 76 Python checks passed, no skips.
- 48 native Dawn image comparisons passed for the exact generated arena,
  relocation, destruction and draw paths.
- Both repaired MSAA shaders passed their 40 native GPU cases / 1,280 component
  comparisons again. Original shader packs and source WASM remain unchanged.
- Full SHA-256 verification passed for all 5,954 original files, the derived
  native module and shader overrides.

```powershell
node --test --test-concurrency=1 test_*.cjs
python -m unittest discover -p 'test_*.py'
node verify_gpu_arenas.cjs
node verify_ms_depth_shaders.cjs
python verify_standalone.py
```

The native route's scalar/vector conventions are corroborated by the
[CitizenFX native reference](https://github.com/citizenfx/natives/blob/master/TASK/TaskVehicleDriveToCoordLongrange.md).
The bindings use this installed WASM's verified functions and padded vectors.
All work remains on `pre-release`; `release` retains the accepted snapshot.
