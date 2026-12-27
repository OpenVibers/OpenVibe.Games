# While you were away: dismissal and the idle chest

Two failures reproduced at the original exact head with the existing game code: clicking the sheet's close button left the backdrop and dialog in the DOM until a 180 ms timer (the immediate-removal assertion failed); the mounted game with a one-hour-old save drew the same window again after closing and reloading (one dialog instead of zero). The closing helper could also run its callback more than once, including after the original button was detached. A save response was not required to reproduce either defect.

The shared sheet now removes both blockers synchronously and returns whether this call dismissed it. The away sheet remembers the save's creation/idle cursor before initiating a collect; it does **not** modify the wallet, idle cursor or server save. Closing without collecting leaves the idle chest available. A failed collect also leaves the chest available; the existing server transaction/idempotency key remains responsible for reward authority. A later cursor is a different absence. An older numeric-text cursor is accepted; a missing/invalid or future cursor is not guessed to be earned time. The cap remains twelve hours. Browser Back dismisses the sheet's same-document entry, and focus returns to the game after dismissal.

Run the focused game tests with the normal test environment:

```
CHROME_BIN=/path/to/chrome node test/run.js casual-away casual-scroll packages__casual__src__casual
```

The Chrome fixture builds the actual entry point and CSS, uses an inert local save and the real game reducer, and never connects to Games or any other service. Both 390 px and 1280 px cover the close button, X, Escape, backdrop, Back, focus, same-absence reload, a later absence, duplicate collect, failed save then manual retry, a twelve-hour cap, a slow device clock, and older or missing cursor data. Browser storage refusal does not stop dismissal; with both persistent and session storage blocked the view cannot remember the dismissal across reloads.
