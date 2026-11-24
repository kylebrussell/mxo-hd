# mxo-web

Feasibility spike for a browser client (WebGPU + WebAssembly) for The Matrix Online emulator
([mxo-hd](https://github.com/kylebrussell/mxo-hd)).

- [docs/FEASIBILITY.md](docs/FEASIBILITY.md): findings, measured performance, what's hard, architecture, roadmap
- [docs/FORMATS.md](docs/FORMATS.md): archive, texture, mesh, material, world and sector formats
- [docs/NETWORKING.md](docs/NETWORKING.md): how a browser reaches hds; handshake packets; proxy vs in-server endpoint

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

Controls: click to capture the mouse, WASD to move, Space/C up and down, Shift for fast, mouse wheel for speed.

## Layout

```
src/formats/   rezmap (.ltb), chunk files, txa, prop/eprf meshes, mla materials, metr worlds, sid sectors
src/world/     district assembly: placement transforms, material resolution, batching
src/render/    WebGPU renderer, camera maths
src/wasm.ts    wrapper over wasm/assembly (vertex bake, BC1/2/3 decode)
tools/         Node probe and benchmark scripts (read-only against an install)
tests/         vitest, synthetic fixtures only
```
