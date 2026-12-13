// TIDELINE entry program (Node 22, standard library only).
//
// The game itself is the static site under game/ — open game/index.html in a
// desktop browser and it plays offline: isometric reef tactics where the
// tide floods the low ground a step further every round or two.
//
// This program is the hand-in step. It stages game/ and screenshots/ into
// the output directory (MAKEFUN_OUTPUT_DIR locally, /output in the grader)
// and writes dossier.json with the vendored make.fun library, so the judge
// reads exactly the bytes that ship. Run it twice and the dossier is
// byte-identical: nothing here depends on clocks, randomness or the network.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Stage the playable game first, then the screenshots that show it.
const staged: Array<[string, string]> = [
  ['game', 'game'],
  ['screenshots', 'screenshots'],
];
mkdirSync(outputDir, { recursive: true });
for (const [from, to] of staged) {
  const source = join(repoRoot, from);
  if (!existsSync(source)) {
    console.error(`main.ts: ${from}/ is missing beside main.ts; nothing staged for it`);
    process.exit(1);
  }
  cpSync(source, join(outputDir, to), { recursive: true });
}

// The scorer's caps for this bounty: the dossier text budget shapes the
// bytes; the rest refuse an entry the scorer would refuse anyway (over 4
// screenshots, one over 256 KiB, an oversized game tree).
const dossier = buildDossier(outputDir, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
});
writeFileSync(join(outputDir, 'dossier.json'), dossier);
console.log(`TIDELINE staged: game/ + screenshots/ -> ${outputDir}, dossier.json ${dossier.length} bytes`);
