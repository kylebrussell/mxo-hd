# Hardline Dreams - Matrix Online Server Emulator

**An actively developed, .NET 8.0 Matrix Online (7.6005) server emulator**

---

## About This Project

This is an actively maintained, modernized fork of the [Hardline Dreams](https://github.com/hdneo/mxo-hd) Matrix Online server emulator, rebuilt for cross-platform .NET 8.0 development, real **7.6005** client compatibility, broad gameplay parity, and automated testing.

**What is Matrix Online?** The Matrix Online (MxO) was an MMORPG set in the Matrix universe that ran from 2005–2009. This server emulator aims to preserve and recreate the game experience using retail packet captures, client data analysis, and live verification against the stock client.

### Highlights

- ✅ **.NET 8.0 LTS & Cross-Platform** — Build and run on macOS, Linux, and Windows with standard `dotnet` CLI tooling and Docker MySQL
- ✅ **Real 7.6005 Client Support** — Verified end-to-end against the stock 7.6005 client with a launcher key-patching script and setup guide
- ✅ **Broad Gameplay Parity** — 543 of 561 audited abilities marked `done`, 469 mission XMLs, PvP & duels, crafting, central storage, vendors/marketplace/trade, subways, hardlines, and full social systems
- ✅ **Hardened Account & Auth Layer** — PBKDF2-HMAC-SHA256 password storage, per-account RSA keys, per-login session keys, login throttling, and stock-launcher refusal dialogs
- ✅ **Automated Verification & Scale Testing** — 3,700+ unit tests in CI, 200+ headless protocol scenarios, native QA fixture harness, and authenticated load testing to 200 concurrent moving clients

---

## Quick Start

### Prerequisites

- [.NET 8.0 SDK](https://dotnet.microsoft.com/download/dotnet/8.0) or later
- MySQL 8.0 (or Docker — see below)
- Matrix Online client (`7.6005` / CR2; legacy CR1 code paths also exist)

### Option 1: Docker Smoke Setup (Recommended for macOS/Linux)

```bash
# Clone the repository
git clone https://github.com/kylebrussell/mxo-hd.git
cd mxo-hd

# Start MySQL, restore, build, run unit tests, and verify server readiness
scripts/smoke-local.sh
```

**See the [macOS Setup Guide](docs/SETUP-macOS.md) for complete platform instructions.**

### Option 2: Manual Setup

**1. Set up MySQL:**
```bash
mysql -u root -p
CREATE DATABASE reality_hd CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'mxo'@'localhost' IDENTIFIED BY 'mxopassword';
GRANT ALL PRIVILEGES ON reality_hd.* TO 'mxo'@'localhost';
FLUSH PRIVILEGES;
EXIT;

mysql -u mxo -p reality_hd < SQL/reality_hd.sql
```

**2. Configure and build:**
```bash
cp Config.xml.dist Config.xml
cp WorldConfig.xml.dist WorldConfig.xml
# Edit Config.xml and WorldConfig.xml with your database and world settings

dotnet restore hds.sln
dotnet build hds.sln
```

**3. Run the server:**
```bash
dotnet run --project "hds/Hardline Dreams MxO server.csproj"
```

When the server finishes booting and prints its ready banner (`Im'running :D`), the Auth, Margin, and World listeners are active.

---

## Current Features & State

This emulator is an ongoing preservation effort with broad playable coverage across core MxO systems. Many flows are **native-verified** against the real 7.6005 client; see [docs/GAMEPLAY-BREADTH.md](docs/GAMEPLAY-BREADTH.md) for the live verification ledger.

### Implemented Features

| System | Status | Notes |
|---|---|---|
| **Auth & Accounts** | ✅ Working | Login, signup service, PBKDF2-HMAC-SHA256 hashing (auto-migrating legacy MD5), per-account RSA & per-login session keys, lockout throttling, and stock-launcher refusal dialogs ([ACCOUNTS.md](docs/ACCOUNTS.md)) |
| **Character Creation & Selection** | ✅ Working | Margin server operational, personality/appearance support, tutorial handoff to Richland |
| **Abilities** | ✅ Working | **543 of 561** abilities marked `done` in [ABILITY-PARITY.csv](docs/ABILITY-PARITY.csv) (5 partial, 6 cosmetic, 6 inaccessible, 1 missing); includes combat styles, buffs/debuffs, Spy stealth/detection ([STEALTH.md](docs/STEALTH.md)), and Coder simulacra/pets ([CODER-PETS.md](docs/CODER-PETS.md)) |
| **Combat System (PvE & PvP)** | ✅ Working | Melee interlock & ranged combat, tactics, Inner Strength, named special-move choreography, Determination mitigation, stealth openers, shared multi-attacker NPC combat, death/resurrection, and loot ([COMBAT-DEPTH.md](docs/COMBAT-DEPTH.md)) |
| **PvP & Duels** | ✅ Working | Native-verified PvP flagging (`/pvp`, PvP zones, org rules), interlock & ranged PvP fights, and full duel lifecycle (challenge, accept/decline, surrender, defeat, reconstruction) ([PVP.md](docs/PVP.md)) |
| **Missions** | ✅ Working | **469 mission XMLs** (`data/missions/`) covering Zion, Machines, and Merovingian story chains plus generated interior missions with navmesh-validated placement, elevators, escorts, late arrivals, and persistence ([MISSIONS.md](docs/MISSIONS.md)) |
| **Vendors, Marketplace & Trade** | ✅ Working | Native-verified vendor buy, sell, appraise, buyback, and recycle (41,788 `VendorPrice` rows, atomic SQL transactions; [VENDOR-ECONOMY.md](docs/VENDOR-ECONOMY.md)), Marketplace search/list/buy, and player-to-player **Secure Trade** ([SECURE-TRADE.md](docs/SECURE-TRADE.md)) |
| **Inventory, Crafting & Central Storage** | ✅ Working | Equipment, stack splitting/merging/consumption, **Code Crafting** (38,663 cookbook recipes, Code Writer, Decompile, Compile), hardline Code Storage upload, and Loading Area **Central Storage** ([CRAFTING.md](docs/CRAFTING.md), [CENTRAL-STORAGE.md](docs/CENTRAL-STORAGE.md)) |
| **Travel (Hardlines, Subways, Hyper-Jump)** | ✅ Working | Complete `.hdl` hardline network & Loading Area reconstruction, native-verified **Subways** (44 connectors / 11 lines), and repaired **Hyper-Jump** resource, timing, landing, and mid-flight redirect handling ([WORLD-DATA.md](docs/WORLD-DATA.md), [HYPERJUMP-RESOURCE-RECORDS.md](docs/HYPERJUMP-RESOURCE-RECORDS.md)) |
| **Social (Teams, Crews, Factions, Mail)** | ✅ Working | Native-verified Teams, Crews (recruit/ranks/First Mate/chat), Factions (founding/ranks/`/fc` chat), paired emotes (`/hug`, etc.), in-game Email, Ignore list, and AFK presence ([GAMEPLAY-BREADTH.md](docs/GAMEPLAY-BREADTH.md)) |
| **World & NPCs** | ✅ Working | Deduplicated ambient city population (~5,560 NPCs from 13,141 source rows), retail-calibrated chase/wander speeds, 4,288 `.metr` sectors across 19 worlds, and smoke-loaded static/nav data across 14 construct maps ([WORLD-DATA.md](docs/WORLD-DATA.md)) |
| **Client Protocol Coverage** | ✅ Broad | **120 handled / 14 partial / 0 wrong** out of 166 tracked 7.6005 client actions (19 never sent by 7.6005, 13 low-impact/deferred), reliable ordered RPC resends, and stock world-reset receipts ([CLIENT-ACTIONS.md](docs/CLIENT-ACTIONS.md)) |
| **Performance & Scale** | ✅ Tested | Spatial grids, lock-free broadcast snapshots, indexed views, and per-pass visibility optimizations — verified passing at **200 concurrent authenticated dense moving clients** with 0 ping timeouts ([SCALE-MOVEMENT.md](docs/SCALE-MOVEMENT.md)) |

### Combat, Ability & PvP Highlights

- **Interlock & Ranged Combat** — Bidirectional melee and firearm combat with optimal range falloff, Rock-Paper-Scissors tactics (Speed/Power/Grab), Inner Strength drain/recovery, and 100+ visual FX
- **Ability Depth** — 543/561 audited abilities done across Martial Artist, Operative/Spy, and Hacker/Coder trees, including Spy stealth/detection contests, Coder simulacra/pets (Remote Proxy, Logic/Patch Daemons, orders, buffs, Detonate/Drain), Determination debuff mitigation, and named special-move choreography
- **PvP & Duels** — Client-rule-aligned opponent eligibility (`PvPServer` modes, safe levels, org rules, PvP zones), `/pvp` flagging, full duel flow, and death/resurrection presentation
- **Shared Multi-Attacker NPCs** — Multiple players can engage the same NPC with shared health, retaliation cadence, and single-claim death/loot/XP accounting

See [docs/ABILITY-AUDIT.md](docs/ABILITY-AUDIT.md), [docs/COMBAT-DEPTH.md](docs/COMBAT-DEPTH.md), [docs/COMBAT-SYSTEM-ROADMAP.md](docs/COMBAT-SYSTEM-ROADMAP.md), and [docs/PVP.md](docs/PVP.md) for technical details.

### Technical Architecture

**Server Components & Default Ports** (see [NetworkBind.cs](hds/utils/NetworkBind.cs)):
- **Auth Server** — TCP `11000` (override: `MXO_AUTH_PORT`) — Login authentication, key exchange, and account lookup
- **Margin Server** — TCP `10000` (override: `MXO_MARGIN_PORT`) — Character selection, creation, and initial loadout/recipe blocks
- **World Server** — UDP `10000` (override: `MXO_WORLD_PORT`) — Main game world, reliable RPCs, views, combat, and missions
- **Console Socket** — TCP `55557` (override: `MXO_CONSOLE_PORT`) — Server management socket
- **Bind Address** — All interfaces by default (override: `MXO_BIND_ADDRESS`, e.g., `127.0.0.1` for local play)

**Core Systems:**
- Entity/View system with spatial indices and indexed per-player view lists for static and dynamic objects
- Reliable ordered RPC resend queue (`MessageQueue`) with ACK tracking and stock world-reset receipt handling
- Pluggable encryption layer (Twofish/RSA auth + per-login session keys for margin and world)
- Automated CI ability audit and packet-research pipelines

---

## Client Setup (7.6005)

Connecting the real Matrix Online **7.6005** client requires two adjustments (detailed step-by-step in [docs/CLIENT-SETUP-PLAN.md](docs/CLIENT-SETUP-PLAN.md)):

1. **Patch `launcher.exe` with this server's RSA root key:**
   ```bash
   python3 scripts/patch-client-launcher.py /path/to/MxO/launcher.exe
   ```
   Back up the stock `launcher.exe` and replace it with the generated `launcher_hd.exe` (keep the filename `launcher.exe`).
   Without `--root-key` this uses the committed **dev** root key, which is fine for a local server. A server other people use runs
   on its own keys (`hds --generate-keys`); patch with `--root-key <keys>/root.pub.xml` for it. See [docs/SERVER-KEYS.md](docs/SERVER-KEYS.md)
   and [docs/HOSTING.md](docs/HOSTING.md).
2. **Point the client at the local server in `autoexec.cfg`** (not `useropts.cfg`, which the temp copy cannot resolve by relative path):
   ```ini
   UseLaunchPad = 0
   AuthServerDNSName = "localauth.mxoemu.info"
   MarginServerDNSSuffix = ".local.mxoemu.info"
   ```
   Public DNS already resolves `localauth.mxoemu.info` and `*.local.mxoemu.info` to `127.0.0.1` for same-machine play; add hosts-file entries only when connecting from another machine or VM.
3. **Launch the client** with:
   ```text
   launcher.exe -nopatch -noeula
   ```
   *(Never pass `-clone` directly; the launcher spawns its own cloned copy.)*

See [docs/CLIENT-SETUP-PLAN.md](docs/CLIENT-SETUP-PLAN.md) for Windows/VM notes, troubleshooting, and optional local dev flags (`MXO_PACKET_LOG=1`, `MXO_DEV_ANY_PASSWORD=1`).

---

## In-Game Commands

Admin and developer chat commands use the `?` prefix. They are **GM-only by default**: a command runs when the account's `users.gm_level` covers it, or on a dev/test server (`MXO_DEV_COMMANDS=1`, or a disposable `mxotest_*` database, and never with `MXO_ENV=production`). Plain players can't run any of them. See [docs/GM-COMMANDS.md](docs/GM-COMMANDS.md) for the levels and the full table. Many developer/QA shortcuts additionally require `MXO_DEV_COMMANDS=1` (and restricted GM inspection RPCs require GM level 2 or `MXO_GM_CHARACTER_IDS=<charIds>`).

| Command | Description | Example |
|---|---|---|
| `?org <OrgId>` | Change organization/alignment (0–3) | `?org 1` |
| `?rep <OrgName> <Amount>` | Set faction reputation | `?rep zion 120` |
| `?gotopos X Y Z` | Teleport to coordinates | `?gotopos 100 50 200` |
| `?spawnobject <GoId>` | Spawn a game object at your location | `?spawnobject 1234` |
| `?rsi <part> <value>` | Change RSI appearance parts | Use with caution |
| `?moa <hexMoa>` | Change MOA (animation state) | Only visible to you |
| `?playanim <animId>` | Play an animation | `?playanim 42` |
| `?spawndatanode` | Spawn a data node | `?spawndatanode` |

Additional dev-only commands (`MXO_DEV_COMMANDS=1`) such as `?additem`, `?compile`, `?pet`, `?tradebot`, `?tp`, `?stuck`, `?sector`, and `?clientactions` are available for local QA and documented in their respective subsystem docs under `docs/`.

---

## Development & Testing

### Project Structure

```text
mxo-hd/
├── .github/workflows/           # GitHub Actions CI (build, unit tests, ability audit bundle)
├── hds/                         # Main server source
│   ├── accounts/                # Password hashing, signup, throttling, per-account keys
│   ├── auth/                    # Authentication server (TCP 11000)
│   ├── margin/                  # Character selection server (TCP 10000)
│   ├── world/                   # Game world server (UDP 10000), RPC handlers, combat, missions
│   └── databases/               # MySQL / EF data access layer
├── data/                        # Tracked world data: 469 mission XMLs, navmesh, NPCs, recipes,
│                                # hardlines, subways, sector properties, vendor prices, statics
├── SQL/                         # MySQL database schema (reality_hd.sql)
├── tests/
│   └── hds.Tests/               # 559 unit test files (3,700+ test methods)
├── tools/
│   ├── HeadlessClient/          # 211 automated protocol scenarios & --mission-sweep
│   ├── NativeQa/                # 663 disposable fixture modes for real 7.6005 client QA
│   ├── LoadTest/                # Authenticated idle/moving/world-NPC scale test harness
│   ├── AbilityAudit/            # Executable ability coverage inventory generator
│   ├── PacketResearch/          # Packet corpus & RPC map analyzer
│   ├── NpcCatalog/              # NPC catalog tooling
│   └── RealClient/              # Real-client harness utilities
├── research/                    # Ability evidence, combat/world data extractors, packet dumps
├── scripts/                     # Smoke test, launcher patcher, cookbook exporter, load tests
├── web/                         # Browser client (WebGPU + WebAssembly) and its .NET proxy; see web/README.md
├── docs/                        # 250+ architecture, protocol, QA, and system documents
├── docker-compose.yml           # MySQL Docker setup
├── Config.xml.dist              # Main configuration template
└── WorldConfig.xml.dist         # World configuration template
```

### Building & Running Verification Suites

```bash
# Build the full solution (Debug or Release)
dotnet build hds.sln
dotnet build hds.sln -c Release

# Run the unit test suite (3,700+ tests)
dotnet test hds.sln

# Full local smoke test with Docker MySQL
scripts/smoke-local.sh

# Run authenticated scale load test (see docs/SCALE-MOVEMENT.md)
scripts/load-test.sh --clients 50 --messages 20

# Generate a fresh local ability audit report (see docs/ABILITY-AUDIT.md)
dotnet run --project tools/AbilityAudit
python3 research/abilities/build_audit.py --output-dir artifacts/ability-audit
```

### Contributing

This fork is actively maintained by Kyle Russell. Issues and pull requests are welcome! Areas where help is especially valuable:

- **Remaining ability parity** — Closing the last 5 partial abilities and remaining edge cases ([docs/ABILITY-AUDIT.md](docs/ABILITY-AUDIT.md))
- **Unrecovered protocol actions** — Researching remaining ignored/partial RPCs such as hovercraft and faction constructs ([docs/IGNORED-CLIENT-ACTIONS.md](docs/IGNORED-CLIENT-ACTIONS.md))
- **Native 7.6005 QA** — Verifying remaining `headless-only` paths in the real client ([docs/GAMEPLAY-BREADTH.md](docs/GAMEPLAY-BREADTH.md))
- **Construct worlds & collision geometry** — Completing Loading Area integration on construct maps and improving line-of-sight beyond the navmesh floor approximation
- **CR1 client compatibility** — Cleaning up legacy CR1 namespace workarounds

**To contribute:**
1. Fork this repository
2. Create a feature branch
3. Make your changes and add/update tests
4. Run `dotnet test hds.sln` and relevant headless/native checks
5. Submit a pull request

---

## About the Data Files

Static game objects (doors, vendors, NPCs, etc.), mission XMLs, navmeshes, recipes, hardline/subway networks, and sector properties are stored under `data/`. Historical static-object exports originated from **Cortana** ([hdneo/cortana-python](https://github.com/hdneo/cortana-python)), supplemented by client-file extractors under `research/` and `scripts/` (for `.metr`, `.hdl`, `Cookbook.cbb`, `goprops`, and `ILDB` animation resources).

---

## Known Issues & Remaining Gaps

- **Remaining ability parity:** 5 abilities remain `partial`, 1 `missing`, and 6 `inaccessible` out of 561 ([docs/ABILITY-AUDIT.md](docs/ABILITY-AUDIT.md))
- **Unrecovered / deferred client actions:** Hovercraft, faction constructs, `/time`, `/range`, and a small set of low-impact RPCs remain unimplemented ([docs/IGNORED-CLIENT-ACTIONS.md](docs/IGNORED-CLIENT-ACTIONS.md))
- **Stealth line-of-sight approximation:** Uses navmesh floor-path sampling rather than full 3D collision raycasting ([docs/COMBAT-DEPTH.md](docs/COMBAT-DEPTH.md))
- **Native QA still pending on a few headless-only flows:** Teammate mission HUD and Get (`team-helper`), Health Pill recipe writing from ingredients, and running NPC corner-chase retest ([docs/GAMEPLAY-BREADTH.md](docs/GAMEPLAY-BREADTH.md))
- **Construct & world-data limits:** Zion Caves has no shipped static/nav data; several constructs have partial Loading Area return support; some legacy door positions retain parsing artifacts ([docs/WORLD-DATA.md](docs/WORLD-DATA.md))
- **Hyper-Jump solver limits:** Resource records, timing, landing reports, and mid-flight redirects are handled, while full retail Super Jump trajectory/fee modifiers remain open ([docs/HYPERJUMP-RESOURCE-RECORDS.md](docs/HYPERJUMP-RESOURCE-RECORDS.md))
- **CR1 client support:** Uses a namespace workaround that still needs refactoring

---

## Documentation Index

| Area | Documents |
|---|---|
| **Setup & Hosting** | [macOS Setup](docs/SETUP-macOS.md) · [General Setup](docs/SETUP.MD) · [Real 7.6005 Client Setup](docs/CLIENT-SETUP-PLAN.md) · [Accounts & Security](docs/ACCOUNTS.md) |
| **Status & Verification** | [Gameplay Breadth Ledger](docs/GAMEPLAY-BREADTH.md) · [Ability Audit](docs/ABILITY-AUDIT.md) · [Client Actions Matrix](docs/CLIENT-ACTIONS.md) · [Remaining Ignored Actions](docs/IGNORED-CLIENT-ACTIONS.md) |
| **Combat & Abilities** | [Combat Depth](docs/COMBAT-DEPTH.md) · [Combat Roadmap](docs/COMBAT-SYSTEM-ROADMAP.md) · [PvP & Duels](docs/PVP.md) · [Spy Stealth](docs/STEALTH.md) · [Coder Simulacra (Pets)](docs/CODER-PETS.md) |
| **Missions & World** | [Missions](docs/MISSIONS.md) · [Mission Sweep](docs/MISSION-SWEEP.md) · [World Data & Networks](docs/WORLD-DATA.md) · [Hyper-Jump Records](docs/HYPERJUMP-RESOURCE-RECORDS.md) |
| **Economy & Items** | [Vendor Economy](docs/VENDOR-ECONOMY.md) · [Secure Trade](docs/SECURE-TRADE.md) · [Code Crafting](docs/CRAFTING.md) · [Central Storage](docs/CENTRAL-STORAGE.md) |
| **Browser Client** | [web/README.md](web/README.md) · [Feasibility](web/docs/FEASIBILITY.md) · [Networking](web/docs/NETWORKING.md) · [Progress](web/docs/PROGRESS.md) |
| **Scale & Research** | [Movement & NPC Scale Testing](docs/SCALE-MOVEMENT.md) · [Packet Research Workflow](docs/PACKET-RESEARCH.md) |

---

## Credits & Acknowledgments

### Original Hardline Dreams Project
- **Original Repository:** https://github.com/hdneo/mxo-hd
- **Community Website:** http://www.mxoemu.com

### Special Thanks
- **Rajkosto** (mxoemu.info) — Foundational work on encryption, GoProps, and core server logic
- **Morpheus** (Hardline Dreams) — Research, packet analysis, and the Cortana parsing tool
- **Draxxx** — Provided working client files (2014)
- **MxOSource** — Mission XML files and resources
- **The MxO Community** — Ongoing support, packet captures, and preservation research

---

## License

Please check the [LICENSE](LICENSE) file in this repository for license information. This is a fan preservation project for a discontinued game.

## Resources

- **This Fork:** https://github.com/kylebrussell/mxo-hd
- **Original Project:** https://github.com/hdneo/mxo-hd
- **Community:** http://www.mxoemu.com
- **Cortana Tool:** https://github.com/hdneo/cortana-python
- **.NET 8.0:** https://dotnet.microsoft.com/download/dotnet/8.0

---

**Welcome back to The Matrix.** 🟢💊
