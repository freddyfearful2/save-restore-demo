# save-restore-demo

A small, self-contained demo of two ideas for a multiplayer survival game:

1. **Full save / restore "as if nothing happened"**: a deterministic grid sim whose *entire* state can be saved, validated and restored, then replayed tick for tick to the same result.
2. **Game data kept apart from the game**: every tile, item, recipe and stat lives in versioned JSON **data sets** owned by accounts. The server validates them, compresses them, and stores them content-addressed, like git.

**Live demo:** https://freddyfearful2.github.io/save-restore-demo/

The site is plain HTML and ES modules. There is no build step and no backend. The "server" and "database" are JS modules running in your browser, backed by `localStorage`. The same engine, validation and store code also runs in Node, and the tests use it there.

## Run it

- Open the Pages URL above, or
- run `python3 -m http.server 8080` (or `npx serve`) in the repo root and open http://localhost:8080.
  Opening `index.html` as a `file://` URL won't work, because browsers block ES modules from file URLs.
- Tests: `npm test` (Node ≥ 22; uses the built-in `node:test`, needs no dependencies or network).

### Controls

| Key | Action |
| --- | --- |
| WASD / arrows | move (click the map first to give it focus) |
| Space | act on the tile you face: chop a tree, mine a rock, hit a wanderer, or add wood to a burning campfire |
| 1–9 | craft recipe N (default: 3 wood + 1 stone → campfire kit) |
| P | place a placeable item (campfire kit) on the buildable tile you face |
| G | throw a stone |

Trees turn into stumps, and stumps regrow into trees on a scheduled timer. A campfire burns fuel every tick, lights up the night, and turns to ash when the fuel runs out. Ash regrows into grass. Pink wanderers (NPCs) move about and throw stones using the seeded PRNG. If you hit one hard enough it drops a stone, and the game schedules a respawn.

## What to try

1. **Game & saves → Save**, play a bit, then **Restore**. The tick, map, timers, inventory and NPCs all come back exactly as saved, and so does the state hash.
2. **Run determinism check**. It saves at tick T, runs N ticks with scripted inputs, restores, runs the same N ticks again, and compares SHA-256 state hashes. It shows **PASS** or **FAIL**.
3. **Data sets** → select `andrew/default`, edit `tileData.json` (e.g. `"health": "3"` or a misspelled key), then **Save as new version**. The server rejects it and lists errors such as `/tileData/tree/health: must be integer`. Fix the value and save. Only the one changed file is stored; the other four are reused by hash.
4. Pick A and B in the history and click **Diff**. You get a per-file, per-key diff. **Revert to** creates a new version that restores an old snapshot.
5. Switch the account dropdown to `alice` and fork `bob/rocky`. The fork costs zero bytes.
6. Start a game on `bob/rocky`, then restore a save made on `andrew/default`. The restore is **refused** with an explanation, and a button offers to switch to the save's data version first.
7. **Storage** shows the file references against the distinct blobs actually stored, the raw size against the gzip size, and the bytes saved. It also lists the `data_files` and `data_versions` tables.

## Repository layout

```
index.html, style.css          static page (GitHub Pages serves the repo root; .nojekyll present)
data/default/*.json            Andrew's default data set: gameData, tileData, itemData, recipes, playerData
src/engine/                    the game: content-free, deterministic, runs in browser and Node
  config.js                    server-controlled constants (TPS) and hard LIMITS
  prng.js                      seedable PRNG (mulberry32); its state is part of the save
  rules.js                     data set -> frozen lookup tables
  sim.js                       createGame / step: world gen, players, NPCs, projectiles, items, timers, queue
  save.js                      saveGame / restoreGame / stateHash + save JSON Schema + invariant checks
  determinism.js               save -> run N -> restore -> run N -> compare
src/data/schemas.js            JSON Schemas (draft-07) for the five data files
src/data/validate.js           the 3 server-side checks: schema, cross-file references, limits
src/store/compress.js          gzip / gunzip via CompressionStream (browser + Node)
src/store/db.js                simulated DB: data_files, data_versions, data_sets, saves
src/store/server.js            validate -> canonicalise -> hash -> compress -> store; history, diff, revert, fork, stats
src/seed.js                    demo accounts andrew / alice / bob and their data sets
src/ui/                        DOM + canvas only (no game logic)
src/util/                      sha256 (sync, dependency-free), canonical JSON
vendor/ajv.bundle.mjs          ajv 8.17.1, bundled once to a single ESM file (see vendor/AJV-LICENSE.txt)
test/*.test.js                 node:test suite
```

## How Andrew's requests map to the code

### A. Full save / restore, "as if nothing happened"

> "It needs to be able to reliably save the state and restore the state as if nothing happened. The end goal is for the entire game to be recreated when restore is called."

| Requirement | Where |
| --- | --- |
| A save captures the **entire** sim state | `serializeState` in `src/engine/save.js`. It covers the tick, the day/night `clock`, the PRNG state `rng.s`, the id counters `nextIds.entity` and `nextIds.event`, and the `grid` with every tile as `[type, health, owner, fuel, growTimerEventId]`. It also covers all `entities`: players with position, facing, health, move cooldown, **inventory** and pending **input**, plus NPCs, dropped items and projectiles. Finally it holds the scheduled game-update **`queue`**, where each event keeps its `id`, the `tick` it fires on, its `type` and its `data`. |
| Timers fire on the same tick after restore | Queue events keep their ids and absolute ticks, and the queue stays sorted by (tick, id). Tiles point at their regrow event by id. Test: *pending timers fire on the same tick after restore*. |
| Seedable PRNG whose state is saved, no `Math.random` | `src/engine/prng.js`. The whole PRNG state is one uint32 inside `state.rng`. World gen, NPC movement and throws, and spawn points all use it. |
| Determinism proof | `determinismCheck` in `src/engine/determinism.js`, the **Run determinism check** button, and the tests in `test/save.test.js`. The state hash is SHA-256 over canonical JSON of the full state. |
| Schema for the save | `buildSaveSchema(rules)` in `save.js`: draft-07, `additionalProperties: false`. It is built from the data set, so the ranges are real: tile type ids must exist, positions must lie inside this map, health must not exceed this data set's max, inventory must fit in this many slots, and so on. |
| Validation of values (types and ranges) | `validateSave` runs the schema with ajv (`allErrors`) and then checks invariants a schema can't express: ids unique and below the counters, entities sorted, clock consistent with the tick, queue sorted with all events in the future, stack sizes respected, grow timers pointing at real events, and players and NPCs standing on walkable tiles. The server re-validates a save before storing it (`putSave`), and `restoreGame` validates before recreating anything. |

**Not restored (by design):**

- Keys currently held down on the keyboard, and the frame-time accumulator of the render loop. These are client presentation state. Note that the player's *input for the next tick* **is** saved, because it lives in the state.
- Canvas rendering, day/night shading and the HUD. These are derived from the state on every frame.
- `savedAt` (the wall-clock time of the save). It is metadata only and is not part of the state hash.
- The seed number typed into the "New game" box. Only the PRNG's *current* state matters, and that is saved.
- UI state: the selected tab, the editor drafts and the selected account.
- The data set itself. A save *references* its data set version (`dataSet.owner/name/versionId/contentHash`) instead of embedding it. Restore loads those rules from the store.

### B. Separate the JSON data from the game

> "is it possible to separate the json data and the game itself? I want them separated in a way that anyone can have their own set of data with version control ideally (eventually it's gonna be linked to their account), and I would have this too"

| Requirement | Where |
| --- | --- |
| Engine has no hard-coded content | `src/engine/sim.js` never names a tile or item. Behaviour comes from data fields: `health`/`drops`/`becomes`, `regrow`, `fuel`/`burnoutTo`, `light`, `buildable`, item `fuel`/`places`/`throwable`, recipes, player and NPC stats, world size, scatter and day length. Test: *renamed tiles/items with new ids still run*. |
| A data set is several JSON files | `gameData`, `tileData`, `itemData`, `recipes`, `playerData` (`data/default/`). |
| Andrew's default set plus per-account sets | `src/seed.js` creates `andrew/default` (2 versions), `alice/big-forest` (fork plus a bigger map) and `bob/rocky` (fork plus rocks and angrier NPCs). The account dropdown simulates logging in. You can only edit data sets you own. Anyone can fork anyone's. |
| Immutable versions identified by content hash | `data_versions` rows are frozen. Each file is identified by `sha256(canonical JSON)`. A version's `content_hash` is the hash of its `{file: hash}` map, and its `id` is the hash of the whole row (files, parent, owner, time, message), like a git commit. |
| History, diff, revert, fork | `server.history`, `server.diff` (per file, then per key path), `server.revert` (a **new** version on top of the head with the old snapshot's files), `server.fork` (a new named ref pointing at the same immutable version, copying nothing, like a git branch). |
| A game is pinned to an exact version | `server.loadForGame(versionId)` returns deep-frozen rules and a `dataRef`. New commits create new versions and never touch old ones, so a running game is unaffected. Test: *a running game is pinned*. |
| Saves record data set + version; mismatch refused | `save.dataSet = {owner, name, versionId, contentHash}`. `restoreGame` throws `DATA_VERSION_MISMATCH` with a clear message when the content hash differs, because tile and item type ids come from the data. The UI then offers to start a game on the save's own version and restore into that. |

### C. Validation and compression when stored in a database

> "if I had them saved to a database, how would I be able to validate to the schema and compress them?"

| Requirement | Where |
| --- | --- |
| Validate on the server before storing | `server.commit` runs `parseFiles` and `validateDataSet` and only then hashes, compresses and stores. Rejected data never touches the tables. Test: *invalid data sets are never stored*. |
| 1. Schema | `src/data/schemas.js` holds JSON Schema draft-07 with ajv (`allErrors: true`), and `additionalProperties: false` everywhere, so `helth` fails. |
| 2. Cross-file references | `validateDataSet` in `src/data/validate.js` checks that recipe inputs and outputs, tile drops, `becomes`/`regrow.to`/`burnoutTo`, item `places`, start inventory, NPC throw item and world tiles all exist. It also checks that ids are unique, the base tile is walkable, and the NPC throw item is throwable. |
| 3. Limits | `maximum`, `maxItems`, `maxProperties` and `maxLength` in every schema, with values from `LIMITS` in `src/engine/config.js` (map ≤ 64×64 and ≤ 3072 tiles, ≤ 20 NPCs, health ≤ 1000, throw range ≤ 32, file ≤ 64 KB, …). `TPS` is **server-controlled**: a data set that sets `tps`, `tickRate`, `maxPlayers` or `maxEntities` is rejected with a specific message. |
| Readable errors | `/tileData/tree/health: must be integer`, `/tileData/tree: must NOT have additional properties 'helth'`, `/recipes/campfire_kit/inputs/0/item: unknown item 'woood'`. In the UI they are shown inline and clicking one jumps to that key in the editor. |
| Compression | gzip via `CompressionStream` (`src/store/compress.js`). Both data file blobs and game saves are stored gzipped. The UI shows raw → gzip sizes per file, per save and in total. |
| Content-addressed storage | `src/store/db.js` has `data_files (hash PK, content, raw_size, stored_size)` and `data_versions (id, owner_account, data_set, parent_version, created_at, message, files: {fileName: hash}, content_hash)`. A new version inserts only blobs whose hash is new. Reading a blob re-checks its hash. The **Storage** tab shows file refs → blobs and bytes saved. |

A real backend would use the same two tables. For example, in Postgres:

```sql
create table data_files (hash char(64) primary key, content bytea not null, raw_size int, stored_size int);
create table data_versions (
  id char(64) primary key, owner_account text not null, data_set text not null,
  parent_version char(64) references data_versions(id), created_at timestamptz not null,
  message text, files jsonb not null, content_hash char(64) not null);
create table data_sets (owner_account text, name text, head_version char(64) references data_versions(id),
  forked_from jsonb, primary key (owner_account, name));
```

`commit` then becomes a transaction: validate, `insert … on conflict (hash) do nothing` for each file, insert the version, and update the head `where head_version = $parent` (optimistic concurrency).

## Assumptions and choices

- **ajv is vendored.** `vendor/ajv.bundle.mjs` is ajv 8.17.1 bundled once with esbuild into one ES module and committed, so the site needs no build step and the tests need no `npm install`. Its default meta-schema is draft-07. ajv compiles schemas with `new Function`, which is fine on GitHub Pages because there is no CSP.
- **SHA-256 is implemented in JS** (`src/util/sha256.js`) because hashing has to be synchronous in the sim, and Web Crypto is async. It is tested against known vectors.
- **Canonical JSON.** Files are stored as pretty-printed JSON with keys sorted recursively. Re-formatting or re-ordering keys therefore doesn't create a new blob, and committing that alone is rejected as "nothing changed".
- **Version id vs content hash.** The version `id` hashes the whole commit row (git-style). The restore check compares the `contentHash` of the data files, so a save still restores after a *revert* that produced identical data under a new version id. Different data is always refused.
- **A third table, `data_sets`,** holds the named, per-account pointer to a head version (like a git branch ref). It is needed for "my data sets", fork and optimistic concurrency. `saves` is a fourth table for game saves.
- **Fork = new ref to the same version.** No files or versions are copied. The first commit on the fork has the original version as its parent, so history runs back across accounts.
- **Accounts are simulated** with a dropdown. Only an account's own data sets can be committed to. Commits always go to `account/name` of the caller.
- **Saves are per account** (slots in the `saves` table). They can be downloaded as JSON and restored from a file. Uploaded files go through the same validation.
- **Integers only in the state.** Float values like the scatter `chance` come from data and are only compared with PRNG output, so the sim is deterministic across JS engines.
- **The determinism check uses scripted inputs** from a separate seeded PRNG, so both runs see identical player actions that chop, throw, craft and place. Afterwards the game continues from the restored copy, whose state is identical.
- The browser DB persists to `localStorage` (gzipped blobs in base64). **Reset demo DB** wipes it and re-seeds. The seeded versions use fixed timestamps, so their ids are the same on every machine.

## Tests

`npm test` runs 30 tests in `test/`:

- `save.test.js`: round-trip equality, determinism after N ticks (several seeds), timers firing on the same tick after restore, save validation (types, ranges, invariants), invalid save refused, data-version mismatch refused, server-side save validation plus gzip, and "no hard-coded content".
- `dataset.test.js`: schema failures (types, misspelled keys, missing keys, missing or unknown files, allErrors), reference failures, limit failures including server-controlled `tps`, and JSON parse errors.
- `store.test.js`: gzip round-trip, sha256 vectors, canonical content addressing, dedupe of unchanged files, invalid data never stored, history and immutability, stale-parent rejection, per-key diff, revert, zero-cost fork plus ownership, pinned running games, persistence round-trip, and corrupt blob detection.
