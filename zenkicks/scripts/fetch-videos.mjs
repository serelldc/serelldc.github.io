// =====================================================================
// "Zenkicks TV": saves the latest videos of the Zenkicks TikTok account to
// data/videos.json, with a copy of each cover image in data/videos/ (TikTok's
// own cover links expire after about two days).
// Used by scripts/fetch-releases.mjs (GitHub Actions, once a day). It reads the
// public profile embed page. If that page cannot be read or looks different,
// nothing happens and the old list is kept.
// =====================================================================
import { readFile, writeFile, mkdir, readdir, unlink, rename, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const USER = 'your_sneakerheadlines';
const PAGE = 'https://www.tiktok.com/embed/@' + USER;
const UA = 'ZenkicksBot/1.0 (+https://serelldc.github.io/zenkicks/)';
const MAX_VIDEOS = 10;

// covers can be 1 MB PNGs: make a small JPEG with whatever the machine has (ImageMagick on GitHub, sips on a Mac)
const run = promisify(execFile);
async function shrink(src, out) {
  const im = [src, '-resize', '360x>', '-quality', '78', out];
  for (const [cmd, args] of [['magick', im], ['convert', im], ['sips', ['-Z', '640', '-s', 'format', 'jpeg', '-s', 'formatOptions', '75', src, '--out', out]]]) {
    try { await run(cmd, args); return true; } catch { /* try the next tool */ }
  }
  return false;
}

// the list sits in a JSON block inside the page; find it wherever it is nested
function findList(o) {
  if (!o || typeof o !== 'object') return null;
  if (Array.isArray(o.videoList)) return o.videoList;
  for (const v of Object.values(o)) { const r = findList(v); if (r) return r; }
  return null;
}

export function parseEmbed(html) {
  for (const m of String(html).matchAll(/<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    let j; try { j = JSON.parse(m[1]); } catch { continue; }
    const list = findList(j);
    if (!list) continue;
    return list
      .filter((v) => /^\d{15,22}$/.test(String(v.id)) && !v.privateItem && (!v.authorUniqueId || v.authorUniqueId === USER))
      .map((v) => ({ id: String(v.id), desc: String(v.desc || ''), cover: v.coverUrl || v.originCoverUrl || '' }))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1)) // ids grow with time: newest first
      .slice(0, MAX_VIDEOS);
  }
  return [];
}

// caption without the hashtags
export const title = (desc) => String(desc || '').replace(/#[^\s#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

const exists = (p) => access(p).then(() => true, () => false);
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export async function videos(today, fetchImpl = fetch) {
  const res = await fetchImpl(PAGE, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
  if (!res.ok) throw new Error('TikTok HTTP ' + res.status);
  const found = parseEmbed(await res.text());
  if (!found.length) throw new Error('no videos found on the page (blocked or changed); old list kept');
  let old = { items: [] };
  try { old = JSON.parse(await readFile('data/videos.json', 'utf8')); } catch { /* first run */ }
  await mkdir('data/videos', { recursive: true });
  const items = [];
  for (const v of found) {
    const before = (old.items || []).find((x) => x.id === v.id);
    let cover = before && before.cover && (await exists(before.cover)) ? before.cover : '';
    if (!cover && v.cover) {
      try {
        const r = await fetchImpl(v.cover, { headers: { 'User-Agent': UA } });
        const ext = EXT[(r.headers.get('content-type') || '').split(';')[0]];
        if (r.ok && ext) {
          const src = `data/videos/${v.id}.src.${ext}`, small = `data/videos/${v.id}.jpg`;
          await writeFile(src, Buffer.from(await r.arrayBuffer()));
          if (await shrink(src, small)) cover = small; // the original is removed by the clean-up below
          else { cover = `data/videos/${v.id}.${ext}`; await rename(src, cover); }
        }
      } catch { /* no cover this time: tried again tomorrow */ }
    }
    items.push({ id: v.id, title: title(v.desc), cover });
  }
  // covers of videos that left the list are removed
  const keep = new Set(items.map((x) => x.cover));
  for (const f of await readdir('data/videos')) if (!keep.has('data/videos/' + f)) await unlink('data/videos/' + f);
  const changed = JSON.stringify(old.items) !== JSON.stringify(items);
  if (changed) await writeFile('data/videos.json', JSON.stringify({ updated: today, user: USER, items }, null, 2) + '\n');
  return { count: items.length, covers: items.filter((x) => x.cover).length, changed };
}
