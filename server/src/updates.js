import { readdirSync, statSync, createReadStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// The phone app update is whatever .apk sits in APK_DIR (newest one if several).
// The phone checks the hash, that it's our package, and that it's newer, before installing.
let cache = null; // { key, sha256 }

export async function currentApk(apkDir) {
  if (!existsSync(apkDir)) return null;
  const apks = readdirSync(apkDir)
    .filter((f) => f.toLowerCase().endsWith('.apk'))
    .map((f) => ({ file: f, path: join(apkDir, f), ...statSync(join(apkDir, f)) }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (!apks.length) return null;
  const apk = apks[0];
  const key = `${apk.path}:${apk.size}:${apk.mtimeMs}`;
  if (cache?.key !== key) cache = { key, sha256: await sha256(apk.path) };
  return { file: apk.file, path: apk.path, size: apk.size, modified: apk.mtimeMs, sha256: cache.sha256 };
}

function sha256(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}
