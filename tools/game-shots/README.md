# Game pictures for /game

Captured from the web game on a local demo server (see tools/admin-demo/build.sh for how to start one, and the web
client from an HNMO checkout on http://127.0.0.1:18081 with `--Launcher:ConnectServerPort=47405`). Needs Chrome and
`npm i playwright-core`; the game UI is hidden in each picture.

- `shoot5.mjs <account> <slot:name,...> [distance] [height]`: close-up of each character on the character selection
  (the class cards; test400 slots 0-4, testgm2 slots 0-1, distance 900, height 155), drawn at twice the pixels.
- `shoot4.mjs <account> <file>`: the character selection (test400: five classes; testgm2: Summoner, Rage Fighter),
  printing where each character stands.
- `shoot3.mjs <map...>`: the GM account visits maps with /move and takes one picture per map.
- `shoot2.mjs <account> <slot> <file>`: enters the game with one character.
