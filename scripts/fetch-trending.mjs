// Builds data/trending.json: the top 100 TikTok videos with stats and top comments.
// Source 1 (best): Apify TikTok scrapers, when the APIFY_TOKEN secret is set.
// Source 2 (no key): video links listed in data/seed.txt, filled in with TikTok's public oEmbed.
import { readFile, writeFile } from 'node:fs/promises';

const TOKEN = process.env.APIFY_TOKEN;
const HASHTAGS = (process.env.TRENDING_HASHTAGS || 'fyp,foryou,viral,trending,funny').split(',');
const COMMENT_VIDEOS = Number(process.env.COMMENT_VIDEOS || 30);
const idOf = u => (String(u).match(/\/video\/(\d+)/) || [])[1];

async function apify(actor, input) {
  const r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?token=${TOKEN}&timeout=280`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  if (!r.ok) throw new Error(`${actor}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

async function fromApify() {
  const items = await apify('clockworks~tiktok-scraper', {
    hashtags: HASHTAGS, resultsPerPage: 60, shouldDownloadVideos: false, shouldDownloadCovers: false });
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
    .filter(v => v.id && !seen.has(v.id) && seen.add(v.id))
    .sort((a, b) => b.plays - a.plays).slice(0, 100);
  if (COMMENT_VIDEOS > 0) {
    try {
      const cs = await apify('clockworks~tiktok-comments-scraper', {
        postURLs: vids.slice(0, COMMENT_VIDEOS).map(v => v.url), commentsPerPost: 15 });
      for (const c of cs) {
        const v = vids.find(v => v.id === idOf(c.videoWebUrl || c.submittedVideoUrl || ''));
        if (v) v.topComments.push({ u: c.uniqueId || c.user?.uniqueId || 'user', t: c.text || '', l: c.diggCount || 0 });
      }
      vids.forEach(v => v.topComments.sort((a, b) => b.l - a.l));
    } catch (e) { console.warn('comments skipped:', e.message); }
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

const videos = TOKEN ? await fromApify() : await fromSeed();
if (!videos.length) { console.error('No videos found; keeping the previous list.'); process.exit(0); }
await writeFile('data/trending.json', JSON.stringify({
  updated: new Date().toISOString(), source: TOKEN ? 'apify' : 'seed', videos }, null, 1));
console.log(`Wrote ${videos.length} videos`);
