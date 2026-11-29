# Browser Trainer and performance changes

Open **Mod menu** above the game, or press **Insert**. The menu releases mouse
capture without opening the native pause menu. Money, Vehicles, Morphs and Toys
call typed engine functions through a reproducible WASM adapter. They do not
type cheat strings. Commands wait for an active engine script context and the
menu reports the engine result rather than assuming that a click succeeded.

- **Money:** set all three Story wallets to $2,000,000,000 or lock them at that
  value. Each write is read back. The lock checks once per second and writes
  only changed balances. It is a refill, not an unbounded integer or an Online
  money feature. The lock ends on reload.
- **Vehicles:** search 298 vehicle definitions extracted from this asset set,
  or enter a model name. The engine validates and streams the model, then spawns
  the vehicle and seats the player as driver. The catalog does not claim every
  vehicle from later retail updates exists in this older build. Trainer spawns
  are capped at 12 concurrent vehicles; **Clear trainer-spawned vehicles**
  deletes only the trainer's tracked vehicles to release their entities.
- **Morphs:** search 338 ambient ped references, including 29 animal references,
  or enter a model name. Engine model availability is checked at selection.
  Michael, Franklin and Trevor restoration buttons are included. Mission
  progression can depend on the normal character model.
- **Toys:** pigeon gun, a one-pigeon launcher, native carbine/ammo provisioning
  and a native test-shot action. Normal bullets still fire. Birds have an
  eight-second lifetime and a maximum count of 12; disabling the mod deletes
  its remaining birds.
- **Properties:** assign the 16 Story businesses and the 12 character storage
  ownership slots (hangars, marinas, helipads and car garages). The operation
  uses the exact persistent records read by this build's owning scripts,
  preserves existing business owners and unrelated flags, and selects an
  eligible owner for each unowned business. It also updates the matching
  purchase stats. **Undo property changes** restores the values captured before
  the first grant in the current session. Residential safehouses and
  mission-gated availability still follow Story progression.

The **Classic** tabs retain the earlier health, invincibility, ammo, wanted,
weather and cheat-code vehicle actions. The game decides whether these classic
cheats can activate during a mission; invincibility lasts five minutes.

**Performance** changes reload the game. These are budgets and targets, not
guaranteed frame rates:

| Profile | Render size / target | Resource budget | File cache budget |
| --- | --- | --- | --- |
| Balanced | 1280×720 / 60 FPS | 512 MiB | 128 MiB |
| Smooth | 960×540 / 30 FPS | 512 MiB | 96 MiB |
| Quality | 1600×900 / 60 FPS | 768 MiB | 192 MiB |

All presets default to two engine cores, reducing the worker/stack footprint.
A four-core test reload stalled at an audio-startup mutex; the two-core launch
passed that stage. Fresh launches on browsers reporting at most 4 GiB select
Smooth; explicit and saved preset choices are preserved. `cores`, `rscmb` and
`iomb` query parameters override the budgets, with a minimum 512 MiB native
streaming setting and a 64–512 MiB file cache. The 384 MiB setting reproduced
missing map surfaces during movement. See [WORLD_STREAMING.md](WORLD_STREAMING.md).

**Mute game sound** persists across reloads and mode changes. `muted=1` forces
the saved preference to muted. Restoring sound requires an explicit checkbox
choice. The AudioWorklet continues draining while its output gain is zero.

## Memory reclamation and the 2397 MB line

The exact engine diagnostic is `[wasm] mem: malloc arena … MB (in use … MB)`.
That counter alone is informational. The supplied memory64 engine starts with
3 GiB of linear memory and declares a 16 GiB maximum; it already has working
heap-growth and refreshed-view paths. This is not a demonstrated 2397 MB cap.
An actual OOM, failed growth, failed allocation or crash is reported separately.

The old high-memory file cache allowed 768 MiB. The new default allows 128 MiB
and expires file reads after 30 seconds idle. Clearing a cache only releases
its reference; in-flight readers keep their data. Fully free 16 MiB GPU vertex
buffer arenas retire after five idle seconds, after commands are submitted,
while retaining one empty reusable arena. Live game allocations are not freed
arbitrarily. The WASM memory itself does not shrink during play.

**Performance → Sample WASM allocator** calls the pinned allocator's own
`dlmallinfo` function and displays arena/in-use memory separately from linear
memory, the file cache and GPU arenas. Sampling is explicit because traversing
allocator metadata has a cost. **Release idle file cache** drops retained file
reads immediately; required data can be fetched again from local files.

The adapted GPU worker briefly holds the previous image when a frame skipped draws
because a shader pipeline is still compiling. It never tests image brightness,
so intentional game fades and mission transitions remain intact. Holds have a
750 ms limit and stop if no pipelines are compiling, so a failed pipeline
cannot indefinitely freeze presentation. Fixed render
dimensions avoid swap-chain reallocations on ordinary window resize. This
reduces a specific cause of black flashes; it cannot eliminate all engine or
GPU stalls. The browser batch adapter now reads up to six local ranges at once
and returns them in the original order. The adapted I/O worker skips the
upstream-only cached-batch probe, which always returned 404 on this static host.

## GitHub menu compatibility

The requested [YimMenuV2](https://github.com/YimMenu/YimMenuV2/tree/enhanced)
was inspected at source level. Its own README describes injecting a Windows
DLL. Its native invoker calls game-specific native handlers through an engine
hook and a crossmap; its renderer uses D3D12 hooks. These do not exist as usable
browser interfaces in the supplied engine. Merely compiling its UI to WASM
would not connect its features to this game.

Browser Trainer is an original single-player implementation. It is not YimMenu, and
does not include or load YimMenu DLLs, injectors or third-party executable code.
No claim of a full YimMenu port or a comprehensive safety audit is made.
The direct bridge now exports selected, named, typed functions from this pinned
WASM engine. It hooks two verified engine update points through an existing
clock import without changing function indices or inventing native-context
offsets. It refuses any original binary with a different SHA-256. Original
source binaries remain unchanged; the generated adapter and its binding/hash
report live in `standalone/runtime/`. This supplies the features listed above,
not the entire Windows menu. See `wasm_native_bridge.py` and `runtime_adapters.py`.

Source references inspected:

- [YimMenuV2 README](https://github.com/YimMenu/YimMenuV2/blob/enhanced/README.md)
- [Native invoker](https://github.com/YimMenu/YimMenuV2/blob/enhanced/src/game/gta/invoker/Invoker.cpp)
- [Heal command](https://github.com/YimMenu/YimMenuV2/blob/enhanced/src/game/features/self/Heal.cpp)

## Skip the opening mission

**Skip intro · Free Roam** immediately loads Sandbox Mode's city, bypassing
Prologue and other missions. The selected performance settings survive this
switch. Story Mode remains available from the top bar and keeps normal mission
progression. The bypass does not mark Prologue completed in a Story save.

Continuing Story Mode directly after Prologue remains unresolved. A public
1.6% PC save from
[lucazpf/gtav-savegame-lucazpf](https://github.com/lucazpf/gtav-savegame-lucazpf/tree/10ab67fadbedc9419ae733a9eeb1824116ea9913)
was tested in the engine's observed native save directory. The browser restored
the data and the engine looked up the file, but gameplay still opened in
Prologue. The pre-test browser save snapshot was restored, and the unsuccessful
importer is not included in the product UI. A save that this engine can load,
or an engine/script-level mission-state bridge, is required for that form of
Story continuation.

## Update an existing local package

```powershell
.\runtime\python.exe prepare_standalone.py --refresh-runtime
```

This refreshes the local launcher, controls, trainer and adapted workers.
It does not redownload or rehash the 24 GB
asset set. The original build workers and `game.wasm` remain byte for byte
unchanged; adapted workers live under `standalone/runtime/`.

The derived WASM uses its SHA-256 in its filename so static hosts can cache
the compiled engine across UI updates. The static server keeps edited scripts
revalidated. `verify_standalone.py` checks the derived module's size, signature,
hash, source hash and loader mapping in addition to the original inventory.

Property globals are pinned to this build too. The adapter validates the
runtime arrays and owner values before mutation, rolls back a failed grant,
and never writes the controller's transient owned-blip flags. The exact owning
functions, script hashes, table layouts and behavior checks are recorded in
`verification/property-evidence.json`. No decrypted scripts or AES keys are
included in the repository.

## Verification on November 29, 2026

Evidence rung: **exercised** in the browser for three-wallet writes/readback,
money lock, Adder spawn and driving, cat morph, Franklin restoration, pigeon
launch/expiry, native carbine provisioning and a native shot producing a bird.
Property grant changed business ownership from 0/16 to 16/16, purchase stats
from 0/16 to 16/16 and personal storage from 0/12 to 12/12. A later refresh
observed 15/15 applicable owned-map markers produced by the normal controller;
the trainer never wrote those transient markers. Undo restored ownership,
purchase stats and storage to their original values. Full income cycles,
individual storage/dropoff behavior and save/reload persistence were not tested.

Allocator sample before driving: arena 2374 MiB / in use 2371 MiB. After the
20-second Adder drive: arena 2374 MiB / in use 2372 MiB. Linear memory stayed
3072 MiB; file cache was 19 MiB / 128 MiB, GPU arenas 48 MiB. These are two
samples from one local run, not a long-session memory or frame-time benchmark.
No GPU arena retirement occurred in these samples because no qualifying empty
arena was observed. The retirement policy is exercised by controlled tests.

The final two-core default reached the world, spawned an Adder, and removed it
through the trainer cleanup action; the player remained standing where the car
had been. Its allocator sample was 2366 MiB arena / 2360 MiB in use inside the
3072 MiB linear memory. Per-page telemetry showed 59/128 MiB file cache and
48 MiB GPU arenas. The instantaneous 58 FPS sample is not a benchmark.

The patched WASM passes WABT validation. The regression suites pass 84 Node and
55 Python checks. Native pigeon firing was tested using the menu's engine
test-shot action; physical mouse firing and pointer lock in the embedded test
browser remain unverified. Screenshots and DOM evidence are in `verification/`.
The original reported black flash was not reproduced under controlled capture;
the changes reduce specific memory/pipeline pressures, not every possible stall.
