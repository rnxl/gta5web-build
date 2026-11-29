# Browser Trainer and performance changes

Open **Mod menu** above the game, or press **Insert**. The menu releases mouse
capture without opening the native pause menu. Player, Weapons, Vehicles and
World actions enter the game's native PC cheat codes through its existing
keyboard/text input block. The game decides whether a command can activate in
the current state; some are unavailable during missions. Invincibility is the
native five-minute cheat, not a permanent god-mode toggle. Repeating some
native cheats changes their level or disables them.

The menu includes health/armour, weapons/ammo, special ability, super jump,
fast running/swimming, explosive/fire ammo, wanted-level changes, weather,
slow motion and vehicle spawns. **Performance** offers Balanced, Smooth and
Quality presets. Changing a preset reloads the game; Smooth targets 30 FPS at
960×540. Balanced targets 60 FPS at 1280×720. Targets are not measured frame
rates. Small-memory devices keep the conservative 512 MB resource budget and
two-core worker profile. Other devices use at most four engine cores.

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

Browser Trainer is an original, limited single-player implementation using
the input interface already present in this package. It is not YimMenu, and
does not include or load YimMenu DLLs, injectors or third-party executable code.
No claim of a full YimMenu port or a comprehensive safety audit is made.
Porting native YimMenu features such as arbitrary teleport, permanent god mode,
noclip or an unrestricted vehicle spawner requires an engine-side native-call
bridge; the repository supplies no C/C++ engine source or such exported bridge.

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
