# mxo-web: the browser client

A browser client (WebGPU + WebAssembly) for The Matrix Online, talking to this repository's emulator (`hds`)
through a small .NET proxy. It started as a separate feasibility spike and was merged into mxo-hd under `web/` with
its history. All commands below run from this `web/` folder.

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

Playing (needs Docker's `mxo-hd-mysql` and a Debug build of this repository's `hds` and `tools/HeadlessClient`):

```
npm run proxy:vendor && npm run proxy:build
npm run proxy                  # disposable mxo-hd server + throwaway DB on random ports, proxy on 127.0.0.1:5175
npm run dev                    # http://127.0.0.1:5174/play.html  (log in as webrunner, any password)
```

For NPCs and fights, start the proxy with `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`. Stop it with
`curl -X POST http://127.0.0.1:5175/dev/shutdown`, which drops the throwaway database.

**Controls** (rebindable with F9; gamepad and touch work too, see `docs/INPUT.md`):
- WASD to move, Shift to run, V for third person, E to use (doors, hardline booths, elevators);
- Tab or click to target, G to engage, T for tactics, Q to withdraw, R to fire;
- O for options (graphics presets Classic to Remastered, HUD scale).

**Pages:**
- `welcome.html`: the player-facing landing page (browser check, sign-up, password change and reset, rules, privacy);
  `play.html?frontdoor=1` previews the production login card. `MXO_WEB_ENV=production npm run build` makes the public
  site (see `../docs/HOSTING.md` "Front door").
- `index.html`: free-camera world viewer.
- `chars.html`: character viewer.
- `hud.html`: offline HUD preview.

**End-to-end checks in `play.html`:** `?e2e=relog`, `fight`, `travel`, `jackout`, `create`, `pad` and `frontdoor` (needs the
account API: `MXO_SIGNUP_HTTP=1` and `MXO_SIGNUP_URL` for the proxy, `MXO_SIGNUP_PORT` for vite).

**Docs:** progress is in `docs/PROGRESS.md`, per-stage details in `docs/STAGE*.md` and the topic docs, and server
change requests in `docs/SERVER-PROPOSALS.md`.

## Layout

```
src/formats/   install formats: rezmap, chunks, txa, meshes, metr/sid/sidi/iprf/slod worlds, rsa render styles,
               moa/mga/ska/ana characters, ilb interlock, fxb effects, sound, uia layouts, ffa fonts
src/world/     streaming world, sky, nav (exterior + interior), dynamic objects (doors, booths, elevators)
src/workers/   sector build workers          src/cache/  local-only OPFS cache of derived data
src/render/    WebGPU renderer, materials, skinned characters, markers, FX, post chain (src/render/post/), settings
src/character/ character assembly, skinning, animation      src/game/  entities, avatars, nameplates, session
src/net/       proxy client and game records (views, margin, combat, chat)
src/combat/    interlock combat controller and HUD hookup  src/ui/    .uia-driven HUD (CSS fallback)
src/input/     action layer, key bindings, gamepad, touch
src/play.ts    the game page: login, select, world, HUD, combat, travel, jack-out
proxy/         .NET smart proxy over mxo-hd's HeadlessClient sessions (+ disposable dev server)
src/wasm.ts    wrapper over wasm/assembly (vertex bake, BC1/2/3 decode)
tools/         Node probe and benchmark scripts (read-only against an install)
tests/         vitest, synthetic fixtures only
```
