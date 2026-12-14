// Builds data/trending.json: the top 100 TikTok videos with stats and top comments.
// Source 1 (best): Apify TikTok scrapers, when the APIFY_TOKEN secret is set.
// Source 2 (no key): video links listed in data/seed.txt, filled in with TikTok's public oEmbed.
import { readFile, writeFile } from 'node:fs/promises';

const TOKEN = process.env.APIFY_TOKEN;
const HASHTAGS = (process.env.TRENDING_HASHTAGS || 'fyp,viral').split(',').map(s => s.trim()).filter(Boolean);
const PER_TAG = Number(process.env.RESULTS_PER_HASHTAG || 60);       // Apify bills per result: hashtags x this
const COMMENT_VIDEOS = Number(process.env.COMMENT_VIDEOS || 10);       // videos that get top comments
const COMMENTS_EACH = Number(process.env.COMMENTS_PER_VIDEO || 10);
const MIN_MINUTES = Number(process.env.MIN_MINUTES_BETWEEN_FETCHES || 0); // skip runs that come too soon, to save credits
const idOf = u => (String(u).match(/\/video\/(\d+)/) || [])[1];

async function apify(actor, input) {
  const r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=280`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(input) });
  if (!r.ok) throw new Error(`${actor}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

// Trending = fast-rising, not most-viewed-ever: views per hour since posting.
// Clips older than MAX_AGE_DAYS only fill in if there are not enough fresh ones.
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS || 30);
export function rank(vids, now = Date.now()) {
  const hours = v => v.created ? Math.max(6, (now - Date.parse(v.created)) / 36e5) : 24 * 365;
  vids.forEach(v => { v.score = Math.round(v.plays / hours(v)); v.fresh = hours(v) <= MAX_AGE_DAYS * 24; });
  vids.sort((a, b) => (b.fresh - a.fresh) || (b.score - a.score));
  vids.forEach(v => delete v.fresh);
  return vids;
}

async function fromApify() {
  const items = await apify('clockworks~tiktok-scraper', {
    hashtags: HASHTAGS, resultsPerPage: PER_TAG, shouldDownloadVideos: false, shouldDownloadCovers: false });
  const seen = new Set();
  const vids = items.map(v => ({
    id: String(v.id || idOf(v.webVideoUrl) || ''),
    url: v.webVideoUrl,
    author: v.authorMeta?.name || v.authorMeta?.nickName || '',
    caption: v.text || '',
    cover: v.videoMeta?.coverUrl || '',
    music: v.musicMeta?.musicName || '',
    plays: v.playCount || 0, likes: v.diggCount || 0, comments: v.commentCount || 0, shares: v.shareCount || 0,
    created: v.createTimeISO || null, topComments: [] }))
    .filter(v => v.id && !seen.has(v.id) && seen.add(v.id));
  rank(vids);
  vids.splice(100);
  if (COMMENT_VIDEOS > 0) {
    try {
      const cs = await apify('clockworks~tiktok-comments-scraper', {
        postURLs: vids.slice(0, COMMENT_VIDEOS).map(v => v.url), commentsPerPost: COMMENTS_EACH });
      for (const c of cs) {
        const v = vids.find(v => v.id === idOf(c.videoWebUrl || c.submittedVideoUrl || ''));
        if (v) v.topComments.push({ u: c.uniqueId || c.user?.uniqueId || 'user', t: c.text || '', l: c.diggCount || 0 });
      }
      vids.forEach(v => v.topComments.sort((a, b) => b.l - a.l));
    } catch (e) { console.warn("comments skipped:", e.message); }
  }
  return vids;
}

async function fromSeed() {
  const urls = (await readFile('data/seed.txt', 'utf8').catch(() => ''))
    .split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  const out = [];
  for (const url of urls.slice(0, 100)) {
    const id = idOf(url); if (!id) { console.warn('skip (no video id):', url); continue; }
    try {
      const o = await (await fetch('https://www.tiktok.com/oembed?url=' + encodeURIComponent(url))).json();
      out.push({ id, url, author: o.author_unique_id || o.author_name || '', caption: o.title || '', cover: o.thumbnail_url || '',
        music: '', plays: 0, likes: 0, comments: 0, shares: 0, created: null, topComments: [] });
    } catch (e) { console.warn('oembed failed:', url, e.message); }
  }
  return out;
}

if (TOKEN && MIN_MINUTES) {
  const prev = JSON.parse(await readFile('data/trending.json', 'utf8').catch(() => '{}'));
  const age = prev.updated && prev.source === 'apify' ? (Date.now() - Date.parse(prev.updated)) / 60000 : Infinity;
  if (age < MIN_MINUTES) { console.log(`Last fetch ${age.toFixed(0)} min ago (< ${MIN_MINUTES}); skipping.`); process.exit(0); }
}
if (process.argv[2] === '--rerank') {
  const d = JSON.parse(await readFile('data/trending.json', 'utf8')); rank(d.videos);
  await writeFile('data/trending.json', JSON.stringify(d, null, 1)); console.log('re-ranked', d.videos.length); process.exit(0);
}
const videos = TOKEN ? await fromApify() : await fromSeed();
if (!videos.length) { console.error('No videos found; keeping the previous list.'); process.exit(0); }
await writeFile('data/trending.json', JSON.stringify({
  updated: new Date().toISOString(), source: TOKEN ? 'apify' : 'seed', videos }, null, 1));
console.log(`Wrote ${videos.length} videos`);
