# Changelog

All notable changes to OpenVibe.Games are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Views on games and creator worlds** (the owner, 12-25: "add the views feature to everything else"): through openvibe-shared's `ov-views.js` (pinned at 4.532.0), the home page's game cards carry `games:game:<scraplandia|salvage-rush|vibe-heroes>` and their views beside the badge. A published creator world carries `games:world:<id>` on its home and `/worlds` cards, at the end of the meta line. Its page shows the count with the visits and carries `data-ov-view-open`, which `ov-views.js` opens once by itself (no opener of our own, which would count it twice). Your own list shows the number without counting your looks. A draft, a taken-down world, or a published one whose owner narrowed its Share sheet (Only me, Specific people, the link: the sheet leaves the status published) carries no ref, no count and no open; the gate is the share audience Everyone, read for each list in one query, and a failed read counts nothing (`worlds/views.ts`, `views_ref` in the worlds API). The audience is the stored share row with the world's stored status (an unpublished or deleted world is never public, whatever a cached copy says), read from the database even when sharing is off (a restart without `OV_OAUTH_CLIENT_SECRET` keeps an owner's Only me), and no reader means no ref. The home page checks it again on every request before serving its cached build, and waits at most 250 ms for it (late, no card carries a ref). `/worlds/<id>` reads it on every request: Only me and Specific people get the 404 unless the viewer is on the share row (with sharing off, its owner signed in through the Network), and the page is `no-cache` (`private, no-store` for a listed viewer) instead of `public, max-age=60`. The worlds API, its map and versions, remixing and joining follow the same audience: a published world narrowed to Only me or Specific people is its owner's, its team's, its list's and staff's (a listed recipient may remix it; moderators, who read it as staff, may also join it). The public list (`/api/worlds`, the home's world cards, the feeds and the menu card, all `listPublished`) leaves out a published world whose share row is anything but Everyone, so its title and owner are not shown. The home's world cards say "2 days ago" without "published" so the number fits the line at 390 px. `viewsEverywhere.test.ts`, `worldsViews.test.ts`, `worldRoutes.test.ts`.
- **The visitor's colours at the first paint** (the owner, 12-25): every page the server sends (the client build's pages, the 404, legal, updates, Steam, world, round, AI match and sign-in pages) carries `openvibe-shared/look-boot` once, first in `<head>`, so a second visit paints the visitor's theme at once instead of the fallback blue while the deferred theme-loader arrives (`apps/server/src/net/lookBoot.ts`).
- **The footer with every OpenVibe site, in the page the server sends** (the owner, 12-27): the client build's pages (the home, a game's page, the editor, worlds, achievements, leaderboards, developers) and the 404 page had an empty `<footer id="ov-footer">` that frame.js filled in. Now openvibe-shared's `footer.ssr` prints it into the page, the same markup for people and crawlers, so the page links every site of the network without a script. The config is frame.js's own: the server runs the served frame.js with the request's host, path and query and passes what it gives `OpenVibeFooter.init` to `ssr()`. footer.js then renders the same footer into the same element and nothing moves, also for a visitor whose browser keeps the Network's ranked Frame (`ov_frame_v2`, Chat before Community for one) or whose first Frame fetch lands after the takeover: frame.js hands the first `init` the Frame the server printed from (none: openvibe-shared's own directory and order), so the links keep their order and their boxes on that page. A game embedded on another site (`/surf/embed`, `?embed=1`) is sent as before, and so is any page if frame.js is missing or fails. `apps/server/src/net/footerSsr.ts`, `apps/client/public/frame.js`, `footerSsr.test.ts`.
- **A script turned off shows on its world's card** (plan card 85, GAMES-02): when the sandbox turns a creator world's script off (over its time per tick, memory or stack, or failing again and again) the world keeps it (migration 0034). `/worlds` shows the owner "Script “counter” 1.0.0 was turned off: it ran too long on a tick." with a "Put back version N" button, N being the newest kept version without that script; with none kept, it says to fix the script. It shows only while the world still has that exact code, so a save or a version put back clears it, and a late stop from a room that was stopping shows nothing. A list that could not be read says so instead of showing none. Nothing new to switch on; scripts still run only with `GAMES_CREATOR_SCRIPTS`. `creatorWorlds.test.ts`, `worldRoutes.test.ts`, `host.test.ts`, `worldsStoppedScript.test.ts`.
- **A creator world's scripts belong to its versions** (plan card 85, GAMES-02): saving a published world's scripts is its next version, each version keeps the scripts that ran with it (migration 0032), `GET /api/worlds/:id/versions` and the editor's Versions tab name them, and putting a version back puts its scripts back and restarts a running world, so an owner can undo a script that went over its tick budget. Versions kept before this have `scripts: null` and leave the scripts alone. The account export carries them. `creatorWorlds.test.ts`, `worldRoutes.test.ts`, `versionsPanel.test.ts`.

- **Each Scraplandia haul records its world version** (plan card 85, GAMES-02): an extraction stores the content digest the room ran at that moment (migration 0028, `game_hauls.world_version`), fixed at the extraction so a mod change before the write cannot move it. The extraction message names it ("World version v2-…"), a guest's hauls keep it when they sign in, and the account export's `game-hauls.json` carries it. Older hauls have none. `progression.test.ts`, `worldEvents.test.ts`.
- **Surf run receipts** (plan card 163): `GET /api/surf/runs/:id` answers an inspectable receipt for a stored run: its server-timed time and splits, the runtime that timed it (`openvibe-browser`), the tick rate, the digest of the compiled map it was simulated on, the sha256 of its stored ghost track, a `comparable` key (`runtime/map@digest/tickRate`) and a sha256 of the whole receipt that anyone can recompute. Runs now store their runtime and map digest (migration 0029); a run stored before has an unknown map and compares with nothing, and a run whose map was replaced by an editor save after the player joined names no map. The receipt holds no name and no account. `surfRoutes.test.ts`, `surfRules.test.ts`.

- **Each round names the world version it was played on** (plan card 85, GAMES-02): a finished Salvage Rush round records, with every score, the content digest its room ran (migration 0030 adds `game_round_results.world_version`), and the round's result page shows it on each board row ("Rank 1 of 4 · version v2-…"). The version is fixed when the score is recorded; a row from before has none and the page names none rather than guessing. Signing in keeps it on a guest's moved rounds, and the account export includes it. Nothing new to switch on. `progression.test.ts`, `resultPage.test.ts`.

- **A remix names the version it copied** (plan card 85, GAMES-02): remixing a published world records its published version number in the credit (migration 0025, `remixed_from.version` in the API), so the world page and `/worlds` say "Remix of X (version N) by Y" and later changes to X do not blur which map the remix started from. Older remixes, and an owner's copy of a map that was never published, show no number. `worldRoutes.test.ts`, `creatorWorlds.test.ts`, `searchIndex.test.ts`.

- **Casual campaign numbers respect the browser's privacy signal** (plan card 162, T22): a browser that sends Global Privacy Control or Do Not Track (`Sec-GPC: 1`, `DNT: 1`, or `navigator.globalPrivacyControl`) is no longer counted under an ad link's `src` and `c`. The page does not send them, the server does not keep them, and the campaign an earlier visit left is removed from the player's save and from this browser's guest save. The page still opens straight into play, and the address bar is cleaned the same way. One rule for page and server, `campaignOf` in `@openvibe/casual`. `packages/casual/src/casual.test.ts`, `apps/server/src/casual/casual.test.ts`.

- **A published creator world cannot be saved or put back to a spawn in the water** (plan card 161): a published world's map goes live with each save, so `PUT /api/worlds/:id/map` with a new map whose Spawn point fails `spawnOnGround()`, and `POST /api/worlds/:id/versions/:n/restore` of a version whose map fails it, answer 422 `spawn_not_on_ground` and change nothing (a refused version puts back neither its map nor its scripts). The check runs in the store's transaction against the locked row's status (`saveMap`/`restoreVersion` take a `playable` check), so a world published while a wet save was on the way refuses it too. The editor shows the server's words; the versions tab already did. Drafts save any map. `worldRoutes.test.ts`, `creatorWorlds.test.ts` (persistence), `saveController.test.ts`.

- **A creator world whose players would start in the water stays a draft** (plan card 161): publishing checks that the map's Spawn point stands on terrain above the sea or on a floor the creator built, at or below the spawn (`spawnOnGround()` in `@openvibe/content`; terrain and pieces measured where physics puts them, so a spawn inside or under the ground, past a turned ground's edge or under a ramp is refused). If not, `PATCH /api/worlds/:id` answers 422 `spawn_not_on_ground` with "Players would start in the water. Open the editor, put the Spawn point on ground, save, then publish.", which `/worlds` shows. An empty map or a spawn past the edge of the ground is refused; the two official example worlds pass. `worldRoutes.test.ts`, `creatorWorld.test.ts`, `exampleWorlds.test.ts`.

- **Published versions of a creator world** (plan card 85, GAMES-02): each time players get a new map (the world is published, or its map is saved while published) it is kept as the next numbered version (migration 0024, the last ten per world). `GET /api/worlds/:id/versions` lists them for whoever may see the world, the world's page says "version N", and the owner puts one back with `POST /api/worlds/:id/versions/:n/restore` (If-Match with the map's revision is required: a stale one is 409 `stale_revision`, and draft work that is no kept version, its map or the scripts the version would replace, is never overwritten, 409 `draft_not_kept`; a running world reloads it at once, and it becomes the newest version). The same map by content (with the same scripts) is no change: no new version, the same revision and ETag, no older version evicted. A world already published before the versions keeps its map as version 1 (migration 0033). The account export part now carries `creator-worlds.json`: each world with its kept versions newest first, maps within the part's size budget (`map_left_out` past it), `versions_not_kept`, and the part's `truncated`/`note` when versions are no longer kept or maps were left out. Erasure removes the versions with the world. `worldRoutes.test.ts`, `creatorWorlds.test.ts`, `accountData.test.ts`.

- **The editor's Versions tab** (plan card 85, GAMES-02): in a creator world (`/editor?world=<id>`) the dock has a Versions tab that lists the world's kept versions, newest first, with the live one marked. The owner can put an older one back: the editor asks first, refuses while there are unsaved changes, then loads the restored map. A team editor sees the list without the button. While the list loads the tab says so, and a list that could not be read says it is unavailable (with no rows or buttons), so neither looks like a world with no versions; when two loads overlap only the newest one's list is shown. The dock's tabs scroll inside their row on a phone and are 44 px tall on touch screens. `ui/versionsPanel.test.ts`.

- **Season boards** (plan card 85, GAMES-02), off until `GAMES_SEASON=<id>,<first day>,<last day>` (UTC, both days counted) is set: the Leaderboards page adds "All scores · This season · Outside the season" to Salvage Rush's best round and Scraplandia's hauls, and each tab says how many players it counts. The boards come from Games' own rows, placed by when each score finished (so older scores are placed too), and count only the scores Play's public boards would take. `GET /api/v1/play/season?title=&board=` gives the season and its counts (503 when they can't be read, never zero); `…/boards/:board?season=in|out` gives one side (404 `no_season_board` for a board the season doesn't split). The season read never holds up the board, a season link keeps its side when the season can't be read, a board answered without that side (a server without season boards) is shown as unavailable rather than as the season's, and the intro names the season the rows were counted for. `season.test.ts`, `playRoutes.test.ts`, `leaderboards.test.ts`.

- **Two official example creator worlds** (plan §4 Games: "creator worlds (none published yet)"; review next step 3): **Beacon Hill**, a sculpted hill with a beacon, a flagstone path, benches, a campfire and three zones, and **The Workshop**, a walled yard with a shed you can walk into, workbenches, crates, props, resource nodes and lamps. They are ordinary v2 map documents (`apps/server/src/worlds/exampleWorlds.ts`) that staff can open in `/editor`, published for the official OpenVibe account by `apps/server/src/worlds/seedExampleWorlds.ts` (`pnpm --filter @openvibe/server exec tsx scripts/seedExampleWorlds.ts`, idempotent, `--revise` updates a changed map) so `/worlds` and the home's creator-worlds section have real entries. A person's world is never touched. `exampleWorlds.test.ts`, `seedExampleWorlds.test.ts`.

- Share: a creator world's page, a round's result page, the leaderboard and the in-game round result now open the network's one Share sheet (`data-ov-share-sheet`, openvibe-shared 4.114.0) with the page's public address. The result page now starts the shared navbar itself, which is what loads the sheet on the first press; `navigator.share` is gone.

### Fixed

- **Saving a world's Scripts sheet no longer overwrites a change that landed while it was open.** The sheet read the list without keeping its revision and saved the whole list back, so a version put back (or a teammate's save) that landed in between was overwritten by the list the sheet had read. The sheet now keeps the revision its read answered (`ETag`) and saves carrying it (`If-Match`): a list that has moved is refused (409 `stale_scripts`, nothing written, no world restarted) and the sheet says so in plain words, and with no revision it writes nothing. A save answers the revision of the list it stored, so saving again in the same sheet is checked against that one, and answers none when another save landed before it could read its own list back. A save without `If-Match` still replaces the list for an API caller that sends none. `worldsScriptsSave.test.ts`, `worldRoutes.test.ts`.

- **An edit made in the map editor while it was offline is no longer saved over the colleague who holds that object's lock.** The editor keeps editing while its collaboration socket is down (that is by design), but the map is saved as one whole document over HTTP and locks never gate that save, so a change made without a lock could be published straight over whoever held the object. The ids changed while the socket was down are now remembered (`collaboration/offlineEdits.ts`), and Save sends nothing — it says why in the status line — while the server's lock table still shows another editor holding one of them, or while the socket is down at all. The work stays local (drafts and Export are unchanged, the unsaved dot stays on) and goes out on the next Save once the object is free; once a save carrying it is stored it is forgotten, so a colleague selecting that object later no longer blocks every save after it (a change made after that save was serialised is still protected). The record is taken from the document's own changes, so an offline undo, redo or spawn move is covered too; a connected undo or redo that touches an object a colleague holds is taken back at once, and moving the spawn now asks for its lock like every other edit. Save asks again after the paint masks upload, so a lock granted to a colleague meanwhile stops it before anything is sent. On a phone the status line was longer than the bar and pushed every message out of sight, so a refused save looked like nothing had happened; the line now gives way to the message. `offlineEditsAreNotPublished.test.ts` (driving the editor's own `collaboration/lockGate.ts`), `architectureAudit.audit.ts`.

- **Adding a shared script to a world no longer brings back a script that was taken out meanwhile.** "Add to a world" read the world's scripts and wrote the whole list back, so a change that landed in between (a version put back, another editor's save) was overwritten by the list read before it. The list now answers its revision as an ETag and the write carries the revision it read (`If-Match`): a list that has moved is refused (409 `stale_scripts`, nothing written, no world restarted), and the page reads the new list and adds to that one, up to three tries; with no revision it writes nothing. A save without `If-Match` still replaces the list, as the Scripts sheet's Save does. `worldsAddScript.test.ts`, `worldRoutes.test.ts`.

- **The map editor lost its collaboration session right after joining.** It sent its camera, selection and
  lock requests as soon as the socket opened, before the server had authorized its `hello`; the server closes
  such a socket, so whenever authorization took longer than the first camera tick the editor sat disconnected
  for four seconds, edited without locks meanwhile, and the lock it had asked for never arrived. It now sends
  only `hello` until the server's `welcome`, counts as connected from then on, and asks again for its
  selection's locks (`apps/client/src/editor/collaboration/editorConnection.test.ts`). This was the intermittent
  red in the editor e2e's model painting checks.
- **A drag at the end of the casual game's view did nothing.** The game view (`.cg-view`) is a scroll area
  inside a page that scrolls, and it held its overscroll, so once the view reached its end a finger drag moved
  neither the view nor the page and the footer could not be reached from the game. The view now passes the drag
  to the page at its end (`apps/client/src/casual/casual.css`; `apps/client/src/casual/casual-scroll.test.ts`
  swipes at the view's end and checks the page moved).
- **A shared /worlds link had no preview.** The creator worlds page carried no Open Graph or Twitter tags, so a
  link posted in Discord or X showed a bare URL. It now has the same card as the home page, with its own title and
  description.
- **No step said to make a pickaxe.** Scraplandia's first steps went from the Stone Axe to "Mine at the quarry", whose
  hint only said a Stone Pickaxe breaks the deposits, and the gather step finished after a single stone. A new
  "Craft a Stone Pickaxe" step follows the axe (2 Wood Planks and 3 Stones), and the gather hint says a log and five
  stones make the first two tools: one pile and one log are exactly both recipes.
- **Townsfolk in the Salvage Rush arena.** The 90-second scrap round ran the content's seven NPC spawns, laid out for
  the procedural world: townsfolk and a warden wandered inside the arena and Rustjaw thugs stood just past its edge.
  A world definition can now name its own NPCs (`npcSpawns`; `[]` is none), and the arena has none. A map's own NPCs
  still win.
- **Touch play's HUD was buried under the controls.** On a phone, the stick (bottom left) and the button grid (bottom
  right) covered the first-steps panel, and the HP, food, water and stamina bars sat on the hotbar. While the touch
  controls show:
  - the hotbar sits above the buttons, in smaller slots;
  - the bars sit above the stick;
  - the waypoint sits under the OpenVibe button;
  - the first-steps panel sits at the top right and shows only the step in progress;
  - the debug status line hides.
- **An empty pile kept saying "E — gather".** When a node had nothing left (the gate piles empty fast when several new
  scrappers arrive together), its prompt still offered to gather and E did nothing. It now says so, for example
  "Loose Stones — picked clean, back within 2 mins" or "Oak Tree — felled, grows back within … mins". A production
  play-test found it: a new guest walked to the north gate, and the branch pile had been emptied a minute earlier.
- **"City Warden — LMB attack".** Looking at a friendly warden or townsperson now shows just their name, so the prompt
  no longer invites you to hit them; a swing still lands. Wildlife says "LMB hunt", and Rustjaw thugs keep "⚠ — LMB
  attack".
- **Scrap City drew every static on its own.** It is several hundred static meshes (walls, wall plates, buildings,
  roofs, doors, stalls), and each textured one had a material of its own because its texture's scale follows its size.
  That came to 165 draw calls in view and 298 shadow casters, with 525 materials.
  - Statics are now merged once built (`render/staticBatches.ts`). Each static's texture tiling is baked into its UVs
    and its tint into its vertex colours, so everything with one texture shares one material, per 32 m square.
  - Lamps, the fountain, statics the water reflects, painted surfaces, per-face styles and glb models stay as they
    were.
  - A live map save unbatches, rebuilds what changed and batches again.
  - Lamp lights switch off by day, not just dim: at intensity 0 a lamp still cost every pixel it was included on. A
    batch is under the lamps' size limit (60 m; the terrain is 210 m).
  - In town: statics went from 165 draw calls to 44 and shadow casters from 439 to 178. The frame came to about 230
    draw calls (720 this evening), and a test browser ran at 38–44 fps instead of 8–13.
- **Far avatars floated, twisted.** The merged copy that stands in for an avatar past 18 m baked each part's world
  position, but a Babylon clone keeps its source's parent, so the joint chain applied a second time: far NPCs hung
  0.4 m up, out of shape. Each copy now drops its parent before baking, and a test checks that the copy stands on its
  feet at a person's height.
- **NPCs cost 150 draw calls in town.** Each avatar is about 14 meshes, so eleven townsfolk and wardens in view drew
  150 times a frame. Past 18 m an avatar, NPC or remote player, now draws as one merged copy of itself in its rest
  pose and skips the animation work. It switches back to the full rig inside 16 m. In town, NPC draws went from 150
  to 4.
- **Shadows halved the frame rate in town.** The shadow pass drew every caster in Scrap City again each frame (about
  390 more draw calls, ~720 a frame), and a test browser dropped from ~50 to ~10 fps. The shadow map is now redrawn
  every third frame, and at once whenever the shadow box moves, so no shadow jumps. That gives ~490 draw calls and
  about twice the frame rate in the same browser.
- **Lamps blacked out the world.** A material uses its first 8 lights, and the town's lamp lights (off by day) were
  created before the sun and sky. A map with a dozen lamps rendered every surface black. The sun and sky now have the
  higher render priority. Each lamp lights only the geometry in its range, and its light goes with its post, so a live
  map save no longer leaks lights.
- **Terrain paint never showed.** The layered surface sampled the paint mask at the base texture's tiled UV. On any
  terrain (base tiling half its extent), the mask read its clamped edge, so one layer covered the whole terrain. The
  mask now spans the surface once, and each layer tiles by its own count.
- **Nights lit from under the ground.** After sunset the sun's light kept the set sun's direction, pointing up out of
  the ground, so the ground got only sky light and nights were brown-black. The light is now the moon's, shining down
  from the moon, a little stronger than the old night light.
- **The first-person hand.** The right fist stood upright in front of a held tool, a flat skin-coloured block in the
  corner of the screen, and the gun's grip sat below the screen's edge. Now the fist closes on each tool's grip, the
  gun's grip or low on an axe or pickaxe handle (the head leaning away), and the forearm runs out of the lower-right
  corner. The arm is lit a little from within, like the tool, so it reads at night.
- **The status line under the OpenVibe button.** In the world, the tick, fps and entity line sat under the folded
  Frame's button in the same corner. It now sits below it.

### Added

- **Salvage Rush's arena looks like a scrapyard pit.** A plated wall runs round the edge with a lamp on each corner
  (they light after dark). Scrap heaps sit against the wall and crates and drums in the far corners, all clear of the
  eight scrap spots and the new spawn pad. It was a bare floor with four coloured boxes.
- **A waypoint for the first steps.** An arrow and a distance at the top of the screen point toward the current
  step's target: "Oak Tree · 30 m". The target is the nearest node in sight that has something left (a starter pile,
  preferring whichever gives what you still lack; an oak; a stone deposit; a scrap pile), else a landmark. The haul step
  points at the recovery bird's announced landing. "The forest is west of town" was all a new scrapper had to find a
  forest over 100 m away.
  - Landmarks are map zones with the wilds' own rules, so they change no gameplay: The Forest, The Quarry and The
    Scrapyard on Scrap Island. They can be moved in the editor.
- **The town's props look like things.** Merchant stalls have a counter, posts, a striped awning in the stall's colour
  and goods on top. Crates have edge boards, barrels have hoops and a bung, and the storage box has a lid and a latch.
  The workbench has legs, a shelf, a vise and a saw, the still has a dome and a pipe, planters grow, and the campfire
  is logs in a ring of stones under an unlit flame. Every prop was its collision shape in one flat colour (the plaza's
  stalls were purple boxes). Each look is one vertex-coloured mesh, so a prop is still one draw call.
- **NPCs look like people.** Wardens, townsfolk and Rustjaw thugs wear the players' own low-poly avatar, so they
  walk, turn and flinch like players. Each is dressed by its archetype (wardens in denim or slate, Rustjaw in rust
  with beards and buzz cuts, townsfolk in everyday colours) and varied by its id. Dust hares are small faceted hares.
  Every NPC was a tinted box with a box head.
- **NPCs in the map, and 26 on Scrap Island.** The v2 map document has `npcs` (an archetype and a ground position),
  and the editor's Entity tool places them: City warden, Townsfolk, Dust hare and Rustjaw thug. A map with NPCs
  replaces the content's seven spawns, which were laid out for the procedural world and stood Rustjaw thugs just
  outside Scrap City's wall. The server matches the NPCs to the map's spawns at boot and on every live save: a spawn
  placed, moved or deleted in the editor shows up at once, and an NPC no spawn claims goes, saved row and all. Scrap
  Island now has:
  - a warden at each gate and one by the spawn square;
  - six townsfolk on the avenues and the ring road;
  - nine hares at the farm and in the fields;
  - six Rustjaw thugs at the far end of the scrapyard, in the deep forest and on Rust Ridge, all beyond a leash's
    reach of a gate.

  Creator worlds still run no NPCs, and a creator map with NPC spawns says so.
- **Something flies off a hit.** Wood chips off a tree or branches, grit off a rock, sparks off scrap, leaves off a
  bush. Before, a swing changed nothing on screen until the server moved a count. Nothing flies toward the camera, and a
  point-blank hit throws smaller pieces. Two thin-instanced meshes draw every particle.
- **Sound.** Scraplandia had none. Every sound is synthesised in the browser, so there are no files to load:
  - footsteps on grass, stone and water;
  - a jump and a landing as hard as the fall;
  - a swing's whoosh;
  - the hit: a thunk on wood, a clack on stone, a ring on scrap, a thud on people;
  - a blip when something goes into the pack, and a chime on a level-up;
  - wind that gusts and rises in a storm, rain, birds by day and crickets at night.

  Under water everything is muffled. Settings has a volume slider (saved; 0 is off). Audio starts on the first click
  or key, as browsers require.
- **First steps.** A new scrapper gets a checklist in the corner:
  - gather branches and stones (piles just inside every city gate);
  - craft a Stone Axe;
  - chop an oak in the west forest;
  - mine at the quarry;
  - salvage the scrapyard;
  - extract a haul.

  Each step says where to go. Progress only moves forward and is kept in the browser, and the list can be closed.
- **Scrap Island, Scraplandia's world (2026-10-19).** Production ran on an empty map document, so a new player
  spawned over open water and drowned within seconds. `apps/server/src/maps/scrapIsland.ts` generates the island as an
  ordinary v2 map document, the file the editor saves, so staff keep editing it in `/editor`. It is deterministic.
  - **Scrap City**, walled and safe: the plaza and fountain, four market stalls, a crafting corner, avenues and a ring
    road, houses, tenements and shacks, lamps and four watchtowers.
  - **The wilds**: the scrapyard (container stacks, a crane, wrecks, scrap piles), the forest (about 200 oaks, berries
    and branches), the terraced quarry, Rust Ridge and its radio mast, the lake and jetty, the farm, the shipwreck
    beach, and ruins along the dirt roads.
  - The terrain is one 420 m heightfield painted grass, rock and sand.
  - Scraplandia's world id is now `scrap_island`: resources re-seed and characters move to the new spawn.
  - Write it with `scripts/writeScrapIsland.ts` (docs/games.md).

- **KTX2 surface textures (M6).** The built-in surface textures ship as KTX2 (Basis ETC1S with mipmaps), beside their
  JPEGs:
  - the GPU keeps them compressed, about a seventh of the memory of a decoded JPEG, which matters most on the low tier;
  - they decode in workers instead of on the main thread;
  - they are a quarter smaller (1.64 MB against 2.17 MB).

  Babylon's decoder is vendored same-origin in `/ktx2/` (`apps/client/scripts/vendorKtx2.sh`, following
  `@babylonjs/core`), so nothing loads from Babylon's CDN. `apps/client/scripts/encodeKtx2.sh` makes the files with
  basisu, flipped vertically, because Babylon does not flip compressed data the way it flips a JPEG. This was checked
  pixel by pixel in Chrome.

  The JPEG is used when WebAssembly or workers are missing, with `?ktx2=0`, with `openvibe.ktx2=off`, or when a KTX2
  fails to load. The server answers `.ktx2` as `image/ktx2`.

- **The casual line and Vibe Heroes (plan T22).** `packages/casual` is a kit for small phone-first games: data
  packs, a server-fought auto-battle, shards and fusing, levels and star-ups, gear, energy, an idle chest with
  offline earnings, daily and weekly quests, a login calendar, earned-only summons with published odds and a
  visible guarantee, and a gem store whose products list exactly what they give. Vibe Heroes (20 original
  heroes, 100 stages in 10 chapters) plays at `/play/vibe-heroes` as a guest, and a sign-in on the same browser
  takes the save into the account. Every currency or item change is a ledger line written in the same
  transaction as the state, under the client's idempotency key (migration 0007). The page loads under 30 KB of
  gzip JS, has its own share card, and keeps an ad link's `src`/`c` with the first visit.

- **Scraplandia "Haul" mode.** Recovery-bird extractions now score haul points:
  each secured valuable scores `count × valuable.points`. Valuable item definitions
  carry per-item points (`salvage_core` 20, `pepper_tonic` 30,
  `blueprint_scrap_pistol` 40, `blueprint_still` 60), defaulting to 10.
- **Scraplandia haul leaderboard.** `scraplandia` joins the leaderboard, ranked by
  summed haul points across all time and this week. The leaderboard page gains a
  Salvage Rush / Scraplandia haul switch.
- **Haul achievements.** Scraplandia gains First haul, Big haul (≥ 500 in one
  extraction) and Haul week (≥ 2,000 in one week), evaluated server-side after each
  recorded haul and shown in the in-game Achievements panel.
