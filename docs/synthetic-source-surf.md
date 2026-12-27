# Compare a synthetic Source receipt with a browser run

This is a local developer probe, not a game mode. It uses the same public receipt and ghost
encoder as Games. The native sample has its own runtime, `openvibe-source`; a shared map
name does **not** make the two times comparable. The fixture does not claim to measure a
compiled native map, player, date, or personal best. It cannot enter either leaderboard.

1. In a **local test** Source.OpenVibe.Games installation, place
   `apps/server/scripts/fixtures/ov_surf_probe.nut` in the mod's `scripts/vscripts/`.
   Run `script_execute ov_surf_probe` from the server console. Save just its one
   `[OV] SURF_SYNTHETIC_V1` line to `event.txt`; the normal SRCDS log prefix is accepted,
   chat and unrelated lines are not. The probe is not installed or started automatically.
2. Save a **local browser runtime's** response from `GET /api/surf/runs/:id` for
   `surf_lagoon` as `browser.json`. The browser player's name and account are not in the receipt.
3. In a temporary directory generate a disposable signing key and independently give the
   comparison process its public key. Do not use a service key or trust a key in the packet:

   ```sh
   umask 077
   openssl genpkey -algorithm ED25519 -out source-test.pem
   openssl pkey -in source-test.pem -pubout -out source-test.pub
   ```

4. With `PROBE` set to the absolute path of this checkout's
   `apps/server/scripts/sourceSurfProof.mjs`, run on Node 22.22 or newer:

   ```sh
   node --experimental-strip-types "$PROBE" send source-test.pem < event.txt > signed.json
   node --experimental-strip-types "$PROBE" compare source-test.pub browser.json < signed.json
   ```

The first command is the Source-side sender. It signs only this fixture; it does not tail a
live log. The second checks the signature, both receipt digests, runtime ids, and shared map,
then prints the two receipts' fields side by side. The signature authenticates the test key
holder's statement, not a live native server or an actual player run. No network request,
automatic launch, production setting, or existing HTTP response changes.
