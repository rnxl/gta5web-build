Standalone GTA5Web browser package

Run Start-Static.cmd. The browser loads the game automatically, with no Start
button. First use opens Story Mode; later launches remember your last mode.
Use the top Story Mode / Sandbox links to switch modes.
The optional local file host requires Node.js. If port 8080 is occupied,
run Start-Static.cmd 8081 instead. Keep the file host running while playing.

Click inside the loaded game once to capture the mouse. Escape releases the
cursor and sends the game's pause key. Mouse movement uses relative captured
input; native PC keys and mouse buttons are forwarded to the engine. Held
inputs are released when the game loses focus. Browsers require a click for
mouse capture, even though game loading starts automatically. Embedded
previews can block capture; open the localhost URL in a separate browser tab.
The generated game page has no XMR donation prompt.

The game engine runs as WebAssembly in your browser. JavaScript bridges the
browser's WebGPU, workers, audio, input and storage APIs. Python and a live
connection to playgta5.com are not used during play.

You may also host this entire folder at the root of any localhost/HTTPS static
site supporting byte ranges and application/wasm. The browser service worker
provides isolation and local batch reads. Do not open index.html via file://.
WebGPU and hardware acceleration are required. Multiplayer is disabled.

source-lock.json identifies the pinned build and manifest. file-integrity.json
lists downloaded source hashes. verification.json reports the separate fresh
file-integrity check when supplied. Game data files are binary assets, not
WebAssembly modules; the executable engine is b/<build>/game.wasm.
