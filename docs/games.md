# Games on the base

## Scraplandia

The default place (`GAMES_PLACE_ID=scraplandia`) loads `SCRAPLANDIA_PACK`. Its persistent
world, inventory, crafting, farming, PvP rules, and editor behavior stay as before. Extraction
events are the scored "Haul" mode: a living player who holds the recovery-bird circle secures
their at-risk valuables, and each secured stack scores `count × valuable.points` haul points.
The pack defines a first-visit achievement and three haul achievements (First haul, Big haul,
Haul week), all unlocked by server-confirmed events.

### Scrap Island, the map

Scraplandia's world is **Scrap Island**, a map document like any the editor saves. The server loads it from
`MAP_PATH`, clients fetch it at `/map.json`, and staff edit it in `/editor` (Save map applies live). Generate a fresh copy with:

    pnpm --filter @openvibe/server exec tsx scripts/writeScrapIsland.ts --out <map.json> [--seed N] [--force]

The generator is `apps/server/src/maps/scrapIsland.ts`. It is deterministic, and it refuses to overwrite an existing
file without `--force`, because that file may hold staff edits.

- **Terrain**: one 420 m heightfield (2 m cells) above the sea at `WATER_LEVEL`, painted grass, rock (slopes, heights)
  and sand (shores) over a dirt base. The dirt shows on the roads.
- **Scrap City** (the safe zone `scrap-city`, walls at ±38.5): the plaza and fountain, four market stalls, a workbench,
  campfire, still and storage, avenues and a ring road (pavement slabs), about 50 houses, tenements and shacks, gates
  in the four walls, four watchtowers and 12 lamps.
- **The wilds**:
  - the scrapyard to the east: container stacks, a crane, wrecks, scrap piles and loot;
  - the forest to the west: oaks, branches and berries;
  - the terraced quarry to the south-west: stone deposits;
  - Rust Ridge to the north, with the radio mast and its red light;
  - the lake to the north-east, with a jetty;
  - the farm to the south-east;
  - the shipwreck beach to the south;
  - ruins along the dirt roads.
- **Starter piles**: two fallen-branch and two loose-stone piles just inside each gate, which need no tool, so a new player's first planks and Stone Axe are close to spawn.
- **First steps** (`apps/client/src/ui/firstSteps.ts`): a checklist in the corner for a new scrapper. The steps are gather, a Stone Axe, an oak (woodcutting level 2), the quarry (mining level 2), the scrapyard and a haul. Progress only moves forward, it's kept in the browser, and the list can be closed.
- **NPCs**: the content's NPC homes fit the layout. Thugs and hares are just outside the walls, wardens and
  townsfolk on the plaza.
- **World id**: `scrap_island`. Changing the id re-seeds resources and moves characters to spawn on the next boot.

## Salvage Rush

The same Games server process also loads `SALVAGE_RUSH_PACK`: a flat 44-metre arena
with primitive obstacles and eight virtual scrap pickup points. Players move on foot. After
a 10-second intermission, a 90-second round begins. Crossing within 1.5 metres of an available
pickup scores one point; it respawns after eight seconds. Ties share a rank. The server reads
positions from its movement simulation; clients have no score intent. A room has its own round.
The HUD shows phase, remaining time and scores. The Tab menu's Achievements panel reads the player's
unlock list in both games. `/play?game=salvage-rush` fetches its own content and joins a Salvage
Rush room on the same WebSocket endpoint. A missing or unknown place in `hello` joins the
`GAMES_PLACE_ID` default. Each place has its own map, world rows, instance registry and room
leases. Room transfers remain within their place. The editor map applies to the configured
default place; Salvage Rush currently uses the map in its built-in content pack.

Completed results are stored in `game_round_results`, keyed by game, round and account key.
Each row also keeps `world_version`, the content digest the room ran when the round ended (the
one a client must match in `hello`), and a round's result page shows it on every board row; rows
recorded before migration 0030 have none and name none.
`game_best_scores` holds each player's all-time best; weekly bests come from the results table.
Scraplandia hauls are stored one row per extraction in `game_hauls`, keyed by account and
extraction event; its leaderboard ranks by the sum of haul points in the period rather than a
single best. Each haul keeps `world_version`, the content digest the room ran at the extraction (the one a client
must match in `hello`): the extraction message says "World version v2-…", a guest's hauls keep it when they sign in,
and the account export's `game-hauls.json` carries it. Hauls from before migration 0028 have none (null), never a
guess. Play's haul board has no version field, so what is posted to Play is unchanged. `game_achievements` stores one unlock per game, criterion and player. Local guest
keys are SHA-256 hashes as for characters; Network subjects remain canonical. No score is written
until the server confirms a round or extraction. `GET /api/v1/games/:game/leaderboard?period=all|week&page=1`
reads the game's board on OpenVibe.Play (below): 25 entries per page (`rank`, `name`, `score`, `signedIn`, with
`pages` and `total`), kept 15 s, the viewer's address forwarded so Play's per-address limits count the viewer; 503
`boards_unavailable` when Play cannot be read. `week` starts Monday 00:00 UTC. `GET /api/v1/players/me/achievements` accepts the same
bearer or `X-Guest-Token` used by the ticket endpoint. Public reads have per-address limits.
The read-only `/leaderboard.html` page shows Salvage Rush's best round scores and Scraplandia's summed haul points, switchable in the page, all time or this week (from Monday 00:00 UTC), 25 a page.
Network account exports include results, best scores, unlocks and hauls; account erasure removes them.
Guest character adoption moves progression (including hauls) to the surviving subject.

## Creator worlds

`/worlds` lists the worlds players built and published; a signed-in OpenVibe account (not a guest) can keep up to
five (`GAMES_CREATOR_WORLDS_PER_PERSON`). A world is made at `/worlds`, built in the map editor at
`/editor?world=<id>` and played at `/play?world=<id>`.

- **Storage:** `creator_worlds` (migration 0010) holds the title, summary, status (`draft`, `published`, `hidden`)
  and the editor's v2 map document; `revision` is its hash and the editor's `If-Match`.
- **Starter ground:** a new world's map is `starterCreatorMap()`: one flat, sculptable grass terrain patch over the whole
  play area (160 m square in 2 m cells, id `ground`). A map's terrain objects are its ground; a blank map has only the
  safety floor, 1.5 m under the sea, so worlds made before 2026-10-27 from an empty map put their players in the water
  until a terrain patch is added in the editor.
- **Publishing needs ground under the spawn:** the owner's first step from draft to published is refused with 422
  `spawn_not_on_ground` when the Spawn point stands on nothing above the sea (`spawnOnGround()`: terrain above the
  water, or a static floor under it), and `/worlds` shows how to fix it. "Under" means at or below the spawn: a
  spawn inside or beneath the ground or a floor falls through it. Each terrain and piece is measured where physics
  puts it (turned, scaled, on the collision triangles). Publishing again and staff putting a world back are not
  checked.
- **A published world keeps ground under the spawn:** its map goes live with each save, so a save of a new map that
  fails the same check is refused with 422 `spawn_not_on_ground` ("Not saved: … Move the Spawn point onto ground, then
  save."), and so is putting back a version whose map fails it (nothing changes, map nor scripts). The store checks
  the world's status under the row's lock, so a world published while a wet save was on the way refuses it too. A
  draft saves any map; a save that changes nothing, and a put-back of the map the world already has, are not checked,
  so a world that went live wet before this check can still be saved as it is until its spawn is moved.
- **Editing:** the owner alone, over `PUT /api/worlds/:id/map`, with no collaboration socket (`/editor-ws` stays
  staff-only). Creator maps use the built-in materials: no uploaded textures, models or paint masks (they wait for
  the Pics safety pipeline), and smaller limits than staff maps (`CREATOR_MAP_LIMITS`: 2 MB, 4,000 statics, 16
  terrains, 400 nodes and props, 64 lights and zones). A save reaches a running world at once.
- **Running:** a world is the place `world:<id>` with the plain creator pack (`creatorWorldPack`, the same def set
  on server and client) and its map as the override. It starts on the first join (inside the router's admission
  chain), runs one room of `GAMES_CREATOR_WORLD_PLAYERS` (16), and stops after `GAMES_CREATOR_WORLD_IDLE_SECONDS`
  (180) empty. At most `GAMES_CREATOR_WORLDS_MAX` (2) run at once, so Scraplandia's tick keeps its budget; a join
  beyond that closes with 4005 `world_unavailable` and the client says the world is not open right now.
- **Sandbox:** characters are read but never saved in a creator world (`worlds/sandboxStore.ts`), and the room has
  no NPCs, world events, rewards, boards or events. Nothing gathered, crafted, traded or dropped in somebody's world
  reaches Scraplandia, the leaderboards or the Inventory. The world's own rows (props, constraints, clock) persist.
- **Remix:** `POST /api/worlds/:id/remix` copies a published world (or one of your own) into a new draft of yours,
  titled "… (remix)", within your world limit. It is yours to change and publish. The copy keeps the credit
  (`remixed_from`, with the title and owner as they were when copied; migration 0013), shown on its page and cards,
  and the original counts `remixes` from other people. A world page's **Remix it** link goes through
  `/worlds?remix=<id>`, which signs you in first if needed and opens the copy in the editor (owner, 2026-10-27: "other
  people can make games just like the same way you can copy our game").
- **Scripts:** a world's own `games-quickjs@1` mods, written at `/worlds` → **Scripts**, checked like an installed
  pack's within the creator limits, and run in its rooms when `GAMES_CREATOR_SCRIPTS=1` (off by default); see
  `mods.md` "Scripts in creator worlds".
- **Team:** an owner adds editors (up to 8) through an invite link (`POST /api/worlds/:id/invite` →
  `/worlds?join=<token>`, the token kept only as its hash, good for 7 days until stopped or replaced; migration 0015).
  Editors save the world's map and scripts and try its draft; the owner alone publishes, renames, deletes and runs the
  team (`GET /api/worlds/:id/team`, `DELETE /api/worlds/:id/team/:subject`, an editor leaves with `…/team/me`).
  Two saves at once are still told apart by the map's revision (409). Team places follow account export and
  deletion. `/api/worlds/mine` lists them as `team`.
- **Official examples:** two published worlds show what the editor can do — **Beacon Hill** (sculpted terrain, a
  beacon, a path, lights and three zones) and **The Workshop** (a walk-in shed, benches, props, resource nodes and
  lamps). They are ordinary v2 map documents in `apps/server/src/worlds/exampleWorlds.ts`; staff open either in
  `/editor`. `apps/server/src/worlds/seedExampleWorlds.ts` publishes them for the official account:
  `pnpm --filter @openvibe/server exec tsx scripts/seedExampleWorlds.ts` (idempotent; `--revise` updates a changed
  map; `GAMES_OFFICIAL_SUBJECT`/`GAMES_OFFICIAL_NAME` choose the account). A person's world is never touched.
- **Asset store:** builds and scripts creators share, free, for anyone's worlds (migration 0016; `/api/assets`,
  the **Asset store** section of `/worlds` and the editor's **Store** tab; up to `GAMES_CREATOR_ASSETS_PER_PERSON`
  (50) each). A **build** is pieces chosen in the editor (boxes and other statics, resource nodes, props and lights)
  with positions relative to the middle of their footprint at its lowest point (`prefabFromObjects`). It passes the
  same checks as a creator map, with smaller limits (`CREATOR_ASSET_LIMITS`: 256 KB, 400 statics, 100 nodes and
  props, 16 lights, within 256 m of its origin). A **script** is one `games-quickjs@1` mod checked as a world's own.
  Sharing credits the world it came from (one you build). Using a build opens the editor of a world you build at
  `/editor?world=<id>&asset=<id>`, which places it where the camera looks, with new ids, as one undo step. Using a
  script adds it to the world's scripts, renamed `…-2` when the name is taken, within the world's four. A use counts
  once per person (`POST /api/assets/:id/use`; never the creator's own). The creator renames or deletes an asset
  (worlds keep their copy); staff take one down (`asset.hidden`, `asset.restored`, `asset.deleted` as
  `games.moderation.action`). Assets and uses follow account export and deletion. Uploaded models, textures
  and sounds wait for the Pics safety pipeline, and paid assets for the owner's prices.
- **View (2D):** the owner shows a world in first person (`3d`, the default) or **top-down** (`top`, migration 0017;
  `PATCH /api/worlds/:id {view}`, `/worlds` → **Switch to top-down**). Top-down looks straight down on the player with an
  orthographic camera (about 20 m of the world top to bottom, north up), so the world plays like a 2D game. WASD (or
  the touch stick) moves along the screen, and the mouse sets the way the character faces, which is what E and the tools
  reach (`input/topDownInputSource.ts`). With no mouse, it faces the way it walks. The pointer is never locked, there
  is no crosshair, and the player's own body is drawn whole, on a ring with a notch the way it faces (yours blue,
  others white; `render/topDownMarkers.ts`). The world, its map, server, physics and rules are the same in both views,
  and a remix keeps the view.
- **Who joins:** anyone for a published world; the owner for a draft; games staff for any. Staff
  (`staff.games.manage` or `staff.moderation.chat`) take a world down with `PATCH {status: "hidden"}`; the owner
  cannot publish it again. Deleting a world removes its place's rows. A world's first publication is the event
  `games.world.published` (OpenVibe.Quest's "Publish a creator world"); staff hiding, restoring or deleting someone
  else's world is a `games.moderation.action` (`world.hidden`, `world.restored`, `world.deleted`). Worlds are in the account export, follow an
  account deletion.
- **Pages and Search:** a published world has its own page at `/worlds/<id>` (server-rendered, the link to share)
  and is an OpenVibe.Search document (`games.index_document.upserted`, contracts 0.195.0, through
  `openvibe-publishing/search-feed` and the event outbox; sequencer `games_index_revisions`, migration 0011). A
  draft, hidden or deleted world is a tombstone; a sweep a minute after boot and every six hours catches up.

## Adding another game

1. Create a `games-content@2` built-in pack with a validated map document and declarative
   rules and achievements. Keep game-specific logic behind a place check.
2. Add a server gameplay module that reads simulated state and emits completed results.
   Never expose score writes as client intents.
3. Add the place to server boot and content selection, with its own `InstanceRegistry`,
   persistence store and gameplay module. Add a client HUD behind a dynamic import and a
   local portal card.
4. Add lifecycle, score integrity, criteria, persistence, join routing and API tests.
   More Games processes may later be used for scale.

OpenVibe.Play (play.openvibe.network, contracts 0.172.0) is the network's home for these per-title results,
achievements and leaderboards. With `GAMES_PLAY_URL` set, Games registers both titles there (Scraplandia's weekly
haul board sums extractions; Salvage Rush's board ranks each player's best round) and posts every round, haul, unlock
and guest adoption from the local tables (`apps/server/src/platform/playSync.ts`, position in `play_sync`). Every post
is idempotent, so the first run imports the history. The in-game boards read Play's (`apps/server/src/platform/playBoards.ts`).
The local tables stay as the record the achievement rules read (a haul's weekly total, a round's unlocks) and the sync's
source; nothing reads them for a board.
