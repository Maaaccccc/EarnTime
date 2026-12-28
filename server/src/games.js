import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// A game is any folder in GAMES_DIR containing game.json + index.html.
// Read fresh on every call so new games show up without a restart.
export function listGames(gamesDir) {
  if (!existsSync(gamesDir)) return [];
  const games = [];
  for (const entry of readdirSync(gamesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
    const manifest = join(gamesDir, entry.name, 'game.json');
    if (!existsSync(manifest) || !existsSync(join(gamesDir, entry.name, 'index.html'))) continue;
    try {
      const meta = JSON.parse(readFileSync(manifest, 'utf8'));
      if (meta.enabled === false) continue;
      games.push({
        id: entry.name,
        title: meta.title || entry.name,
        description: meta.description || '',
        icon: meta.icon || '🎮',
        art: meta.art || null,     // a drawing from _shared/art.js, used instead of the icon
        color: meta.color || null, // card color on the games screen
        rounds: Number.isInteger(meta.rounds) && meta.rounds > 0 ? meta.rounds : 3, // default; the panel can change it per phone
        passScore: typeof meta.passScore === 'number' ? meta.passScore : 0,
        order: typeof meta.order === 'number' ? meta.order : 100,
        url: `/games/${entry.name}/`,
      });
    } catch (err) {
      console.warn(`games: skipping ${entry.name}: ${err.message}`);
    }
  }
  return games.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}
