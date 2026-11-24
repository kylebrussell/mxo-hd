# mxo-web

Feasibility spike for a browser client (WebGPU + WebAssembly) for The Matrix Online emulator
([mxo-hd](https://github.com/kylebrussell/mxo-hd)).

- [docs/FEASIBILITY.md](docs/FEASIBILITY.md): findings, measured performance, what's hard, architecture, roadmap
- [docs/FORMATS.md](docs/FORMATS.md): archive, texture, mesh, material, world and sector formats
- [docs/NETWORKING.md](docs/NETWORKING.md): how a browser reaches hds; handshake packets; proxy vs in-server endpoint
- [docs/STAGE2.md](docs/STAGE2.md): the smart proxy and `play.html`: login, character select, world load, spawn, movement confirmed by the server

## No game assets here

This repository contains **no** game data, converted or otherwise. The client reads the user's own MxO install at
runtime, either through the browser's directory picker or through the dev server's read-only `/install/` route. Tests
use synthetic fixtures generated in `tests/synth.ts`. `.gitignore` blocks the game file extensions as a safety net.

## Run

```
npm install
npm test                       # build WASM (AssemblyScript) + synthetic-data unit tests
npm run dev                    # http://127.0.0.1:5174/  then "Choose MxO folder…"
```

Optional: put `MXO_INSTALL=C:/path/to/MxO` in `.env.local` (gitignored). The dev server then serves the install at
`/install/` (localhost only, Range requests, read-only), and `?auto&world=tutorial&count=36` loads straight away.
`npm run probe -- "" slums` parses a whole district from the install and prints statistics only.

Stage 2 (into the world through the proxy; needs Docker's `mxo-hd-mysql` and a built mxo-hd next to this repo):

```
npm run proxy:vendor && npm run proxy:build
npm run proxy                  # disposable mxo-hd server + throwaway DB on random ports, proxy on 127.0.0.1:5175
npm run dev                    # http://127.0.0.1:5174/play.html  (log in as webrunner, any password)
```

Controls: click to capture the mouse, WASD to move, Space/C up and down, Shift for fast, mouse wheel for speed.

## Layout

```
src/formats/   rezmap (.ltb), chunk files, txa, prop/eprf meshes, mla materials, metr worlds, sid sectors
src/world/     district assembly: placement transforms, material resolution, batching
src/render/    WebGPU renderer, camera maths
src/net/       proxy client (WebSocket) and game records: 06 world load, chat, creations, 03 movement
src/play.ts    Stage 2 page: login → character select → world → spawn → walk, server confirmations in the HUD
proxy/         .NET smart proxy over mxo-hd's HeadlessClient sessions (+ disposable dev server)
src/wasm.ts    wrapper over wasm/assembly (vertex bake, BC1/2/3 decode)
tools/         Node probe and benchmark scripts (read-only against an install)
tests/         vitest, synthetic fixtures only
```
