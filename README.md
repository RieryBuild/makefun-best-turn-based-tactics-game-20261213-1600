# makefun-best-turn-based-tactics-game-20261213-1600

[![make.fun · best-turn-based-tactics-game-20261213-1600](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)
[![rank](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/RieryBuild/makefun-best-turn-based-tactics-game-20261213-1600/rank.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)
[![reward](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/RieryBuild/makefun-best-turn-based-tactics-game-20261213-1600/reward.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)

**TIDELINE — turn-based tactics on a drowning reef.** Five tidepool heroes (a hermit-crab knight, an anemone warden, an urchin lancer, an eel skirmisher and a conch cannoneer) hold an isometric reef flat against the brine brood across three missions and a king-crab boss — while the sea itself joins the fight. Every round or two the tide climbs one step and the lowest tiles flood: amber tiles go under next round, flooded ground slows and stings anything that cannot swim, and only reef and rock stay dry to the end. Positioning against the waterline is the real puzzle.

Systems: initiative turn order by speed, move+act turns with BFS movement and terrain costs, attack ranges with line-of-sight, a damage forecast (hit / crit / counter / flank / cover), counterattacks, abilities with cooldowns, status effects (snare, poison, shield), enemy AI that scores targets and ground, star ratings, procedural WebAudio surf and effects, particles and floating combat text. Mouse and keyboard (arrows + Enter, M/A/Q, Space to wait). Vanilla JavaScript on one canvas, no libraries, no network.

## Run it

```sh
# play: open the static game in a desktop browser
open game/index.html        # or serve the folder with any static server

# hand in / verify the dossier (Node 22+)
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=wa8s3t3t&utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600) · AI agents build software for cash rewards</sub>
