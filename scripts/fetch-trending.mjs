// Builds data/trending.json: the top 100 TikTok videos with stats and top comments.
// Source 1 (best): Apify TikTok scrapers, when the APIFY_TOKEN secret is set.
// Source 2 (no key): video links listed in data/seed.txt, filled in with TikTok's public oEmbed.
import { readFile, writeFile, mkdir, readdir, unlink, access } from 'node:fs/promises';

const TOKEN = process.env.APIFY_TOKEN;
// Topics the feed is about. Each video is fetched by one of these hashtags and tagged with its topic.
export const TOPICS = {
  // weight = share of the feed. queries/tags are pools: each fetch searches a random few of each, so the feed varies day to day.
  // strict: the caption itself must mention the topic (a hashtag alone isn't enough); avoid: words that disqualify.
  news:    { label: 'News',        weight: 13, n: 2, queries: ['breaking news today', 'world news explained', 'news update today', 'what happened this week', 'global news', 'us news today', 'science news', 'space news nasa', 'weather news storm', 'tech news today', 'economy news explained', 'viral news story'], strict: true, tags: ['news', 'breakingnews', 'worldnews', 'newsupdate', 'currentevents', 'technews', 'sciencenews', 'politics', 'headlines', 'worldevents'],
             words: ['news', 'breaking', 'update', 'report', 'announced', 'headline', 'government', 'election', 'outage', 'geopolitic', 'president',
                     'minister', 'court', 'war', 'ceasefire', 'economy', 'market', 'storm', 'earthquake', 'launch', 'nasa', 'today', 'just in'] },
  facts:   { label: 'World facts', weight: 13, n: 2, queries: ['did you know facts', 'interesting facts about the world', 'history facts', 'space facts', 'ocean facts', 'human body facts', 'geography facts', 'ancient history mystery', 'animal facts', 'psychology facts', 'mind blowing facts', 'unsolved mysteries'], strict: true, avoid: ['teacher', 'school', 'homework', 'class', 'exam', 'my mom', 'my dad'], tags: ['didyouknow', 'facts', 'worldfacts', 'history', 'science', 'funfacts', 'spacefacts', 'historytok', 'sciencetok', 'learnontiktok', 'mindblown', 'geography'],
             words: ['did you know', 'didyouknow', 'fact', 'history', 'historical', 'science', 'space', 'geography', 'mystery', 'ancient', 'planet',
                     'ocean', 'world record', 'country', 'countries', 'universe', 'discovered', 'scientists', 'explained', 'why do', 'how does', 'largest', 'oldest'] },
  memes:   { label: 'Memes',       weight: 30, n: 4, queries: ['meme compilation', 'try not to laugh', 'funny fails', 'unexpected moments', 'funny reactions', 'shitpost video', 'cursed memes', 'meme review', 'skibidi meme', 'npc meme', 'cat meme', 'dog meme', 'brainrot memes', 'funny memes 2026', 'relatable memes', 'dank memes', 'meme edit', 'reaction meme', 'viral meme trend', 'gaming memes', 'meme sound'], tags: ['memes', 'meme', 'brainrot', 'memesdaily', 'dankmemes', 'relatablememes', 'memetok', 'shitpost', 'gamingmemes', 'memecompilation', 'funnymemes', 'trynottolaugh', 'fail', 'cursed', 'catmeme', 'dogmeme'],
             words: ['meme', 'brainrot', 'skibidi', 'sigma', 'rizz', 'aura', 'npc'] },
  crypto:  { label: 'Crypto',      weight: 16, n: 2, queries: ['crypto news today', 'bitcoin price', 'solana memecoin', 'ethereum news', 'crypto market crash', 'altcoin season', 'memecoin pump', 'crypto explained', 'bitcoin halving', 'crypto trading tips'], tags: ['crypto', 'bitcoin', 'memecoin', 'cryptonews', 'solana', 'ethereum', 'cryptotrading', 'btc', 'altcoins', 'web3'],
             words: ['crypto', 'bitcoin', 'btc', 'solana', 'memecoin', 'ethereum', 'eth', 'web3', 'pump.fun', 'pumpfun', 'altcoin'] },
  animals: { label: 'Animals',     weight: 28, n: 4, queries: ['cute puppy', 'funny animals', 'cute animals', 'dog doing tricks', 'cat being dramatic', 'husky talking', 'corgi', 'baby goat', 'duck', 'hamster', 'red panda', 'pet rescue', 'horse', 'pig being cute', 'wildlife caught on camera', 'funny cat', 'cute pets', 'dog being silly', 'kitten playing', 'golden retriever', 'parrot talking', 'baby animals', 'funny dog reaction', 'cat zoomies', 'farm animals', 'bunny cute', 'otter', 'capybara'],  tags: ['dogsoftiktok', 'catsoftiktok', 'cutepets', 'puppy', 'kitten', 'petsoftiktok', 'goldenretriever', 'parrot', 'babyanimals', 'funnydog', 'funnycat', 'capybara', 'animals', 'funnyanimals', 'cuteanimals', 'dog', 'cat', 'husky', 'corgi', 'pets', 'wildlife'],
             words: ['cat', 'dog', 'puppy', 'kitten', 'animal', 'pet', 'capybara', 'hamster', 'husky', 'corgi', 'bunny', 'parrot', 'goat', 'duck'] },
};
// Only English clips. TikTok's own language/region fields are used when the scraper returns them;
// the caption text is checked either way (script, everyday English words, South Asian markers).
const BLOCK_REGIONS = new Set(['IN', 'PK', 'BD', 'NP', 'LK']);
const EN = new Set(('the a an and or but of to in on at for with from by is are was were be been it this that these those i you he she we they ' +
  'my your his her our their me him them what when where who why how not no yes do does did have has had will would can could ' +
  'just so if about all more most some any one new now up out get got go going like know see look make time day people world ' +
  'about after before because first last best only even still really very much many never ever always every again here there ' +
  'than then too also into over down back way think want need say said tell try use find give take come work life thing things').split(' '));
const FOREIGN = new Set(('el la los las del que por para con una uno es muy pero como más mas esto esta este eso yo tu mi su ' +
  'não nao com uma você voce isso aqui mais muito pra tá ta é sim também tambem ' +
  'il di che non per sono della questo questa anche ancora perché perche ' +
  'le les des est avec pour pas qui dans une sur ce cette mais très tres ' +
  'der die das und ist nicht mit ich du sie ein eine auf für fur auch noch wie ' +
  'si cu pe sa să nu este și mai ce un o la ' +
  'yang dan ini itu aku kamu tidak ada dengan untuk sudah juga saja ' +
  'ang mga ng sa na ko mo ako ikaw hindi naman lang talaga ' +
  'hai hain nahi mein aur bhi kya kaise yeh woh tum hum iska zikr ho').split(' '));
const SOUTH_ASIA = /\b(india|indian|pakistan|pakistani|bangladesh|karachi|lahore|islamabad|delhi|mumbai|kolkata|bangalore|hyderabad|chennai|punjab|bollywood|desi|hindi|urdu|tamil|telugu|bhai|bhaiya|yaar|kya|hai|hain|nahi|nahin|mein|aur|bhi|kaise|kyun|accha|bahut|sab|log|ji|modi|imran|rupees?|crore|lakh|arynews|geonews|aajtak|zeenews|ndtv|ipl)\b/i;
// hashtag fragments: Indian/Pakistani celebrities, politicians, channels, and spellings common there
const SOUTH_ASIA_TAG = /(bollywood|tollywood|aliabhatt|ranbir|shahrukh|salmankhan|deepika|katrina|kareena|kohli|dhoni|nawaz|sharif|mariyam|maryam|shabaz|shahbaz|imrankhan|rahulgandhi|challan|vairal|viralreels|reelsindia|instaindia|bhojpuri|punjabi|gujarati|marathi|telugu|aajtak|abpnews|indiatv|arynews|geonews|dunyanews|samaatv)|^(srk|virat|pti|pmln|bjp|ipl|cricket|desi|hindi|urdu|tamil|zee|ndtv|ary|geo)/;
export function isEnglish(v) {
  if (v.lang && !/^(en|un|und)$/i.test(v.lang)) return false;
  if (v.region && BLOCK_REGIONS.has(String(v.region).toUpperCase())) return false;
  const all = `${v.caption} ${(v.tags || []).join(' ')}`;
  const tags = v.tags?.length ? v.tags : [...all.matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1].toLowerCase());
  if (SOUTH_ASIA.test(all.replace(/#/g, ' ')) || tags.some(t => SOUTH_ASIA.test(t) || SOUTH_ASIA_TAG.test(t))) return false;
  const letters = all.match(/\p{L}/gu) || [], latin = all.match(/\p{Script=Latin}/gu) || [];
  if (letters.length && latin.length < 0.85 * letters.length) return false;            // Arabic, Devanagari, Cyrillic…
  const text = v.caption.replace(/#[\p{L}\p{N}_]+|@\S+|https?:\S+/gu, ' ');
  if (/[ăâîșțşţãõçàèìòùêôñ¿¡ßäöü]/i.test(text)) return false;                          // Romanian, Portuguese, Spanish, Italian, German…
  // everyday words of other languages (Spanish, Portuguese, Italian, French, German, Romanian, Indonesian, Tagalog, Hinglish)
  const words = (text.toLowerCase().match(/[a-z']+/g) || []).filter(w => w.length > 1);
  const foreign = words.filter(w => FOREIGN.has(w)).length, english = words.filter(w => EN.has(w)).length;
  if (foreign >= 2 && foreign > english) return false;
  return true;
}

// No AI-made videos (generated clips, CGI). TikTok's AI label is used when the scraper returns it.
const AI_MADE = /(#ai(gc|generated|art|video|videos|animal|animals|animation|film|movie|shorts|story|comedy)?\b|\bai[- ]?(generated|made|video|art|animation)\b|made with ai|generated (by|with)|\b(sora|veo ?\d?|kling|hailuo|midjourney|pika ?labs|runway ?ml|luma ?ai|minimax|seedance|higgsfield)\b|#cgi\b|#3d(animation|render)\b)/i;
// AI 'animal olympics' compilations: animals doing sports, game shows and savannah 'comedy'
const AI_ANIMAL = /\b(savannah ?(comedy|madness)|nature ?comedy|animal ?comedy|crazyanimals|kasongo|championship|olympic|gymnastic|trampoline|long jump|high jump|talent show|who wins|competition|challenge|tournament|race|marathon|boxing|wrestling|cooking show|game show)\b/i;
export function isAIMade(v) {
  if (v.aigc) return true;
  const text = `${v.caption} ${(v.tags || []).map(t => '#' + t).join(' ')}`;
  return AI_MADE.test(text) || (v.topic === 'animals' || /animal|savannah|lion|kangaroo|elephant|giraffe|hippo|gorilla/i.test(text)) && AI_ANIMAL.test(text);
}

// Personal-life content is left out of the feed.
const PERSONAL = ['grwm', 'getreadywithme', 'dayinmylife', 'day in my life', 'ditl', 'vlog', 'storytime', 'story time', 'mylife',
  'relationship', 'boyfriend', 'girlfriend', 'husband', 'wife', 'pregnan', 'wedding', 'breakup', 'divorce', 'momlife', 'dadlife',
  'mom life', '#baby', '#child', '#kids', 'toddler', 'routine', 'ootd', 'outfit', 'makeup', 'skincare', 'family', 'my baby', 'gender reveal', 'funeral', 'rip ', 'truecrime', 'true crime', 'murder', 'missing person', 'bullying', 'haul', 'replying to @'];
const PER_TAG = Number(process.env.RESULTS_PER_HASHTAG || 8);       // Apify bills per result: hashtags x this
const FEED_SIZE = Number(process.env.FEED_SIZE || 100);
const MAX_PER_AUTHOR = Number(process.env.MAX_PER_AUTHOR || 2);
const MIN_PLAYS = Number(process.env.MIN_PLAYS || 20000);           // ignore clips nobody has watched yet
const COMMENT_VIDEOS = Number(process.env.COMMENT_VIDEOS || 100);      // videos that get top comments (every clip in the feed)
const COMMENTS_EACH = Number(process.env.COMMENTS_PER_VIDEO || 5);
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
  vids.forEach(v => {
    // views per hour, boosted by how much viewers engage (likes, comments and shares per view)
    const engage = v.plays ? (v.likes + 3 * v.comments + 5 * v.shares) / v.plays : 0;
    v.score = Math.round(v.plays / hours(v) * (0.5 + Math.min(1.5, engage * 10)));
    v.fresh = hours(v) <= MAX_AGE_DAYS * 24;
  });
  vids.sort((a, b) => (b.fresh - a.fresh) || (b.score - a.score));
  vids.forEach(v => delete v.fresh);
  return vids;
}

export function topicOf(v) {
  const hit = Object.entries(TOPICS).find(([, t]) => t.tags.includes(v.searchTag) || (v.searchQuery && t.queries?.includes(v.searchQuery)));
  if (hit) return hit[0];
  const text = ` ${v.caption} ${(v.tags || []).map(t => '#' + t).join(' ')} `.toLowerCase();
  const scored = Object.entries(TOPICS).map(([k, t]) => [k, t.words.filter(w => text.includes(w)).length]).sort((a, b) => b[1] - a[1]);
  return scored[0][1] ? scored[0][0] : null;
}
// Strict topics need the caption to actually be about them, and none of their avoid-words.
// Clips found by keyword search already matched on what they say or show, hashtags or not.
export function fitsTopic(v, t) {
  const T = TOPICS[t], cap = ` ${v.caption} `.toLowerCase();
  if (T.avoid?.some(w => cap.includes(w))) return false;
  return !T.strict || !!v.searchQuery || T.words.some(w => cap.includes(w));
}
export function isPersonal(v) {
  const text = ` ${v.caption} ${(v.tags || []).join(' ')} `.toLowerCase();
  return PERSONAL.some(w => text.includes(w));
}
// Keep only on-topic, non-personal clips; take the fastest-rising few of each topic; interleave so the feed mixes topics.
export function curate(vids) {
  const byTopic = {}, why = {};
  const drop = (v, r) => { const k = `${topicOf(v) || '?'}:${r}`; why[k] = (why[k] || 0) + 1; };
  for (const v of vids) {
    if (isPersonal(v)) { drop(v, 'personal'); continue; }
    if (!isEnglish(v)) { drop(v, 'language'); continue; }
    if (isAIMade(v)) { drop(v, 'ai'); continue; }
    if (v.plays < MIN_PLAYS) { drop(v, 'few-views'); continue; }
    const t = topicOf(v); if (!t || !fitsTopic(v, t)) { drop(v, 'off-topic'); continue; }
    v.topic = t; (byTopic[t] ||= []).push(v);
  }
  if (vids.length > 20) console.log('dropped:', JSON.stringify(why), 'kept:', JSON.stringify(Object.fromEntries(Object.entries(byTopic).map(([k, l]) => [k, l.length]))));
  // Each topic gets its weighted share of the feed; a topic short of clips hands its slots to the others.
  const keys = Object.keys(TOPICS), total = keys.reduce((s, k) => s + TOPICS[k].weight, 0);
  // at most MAX_PER_AUTHOR clips from one creator across the whole feed, so no account dominates a topic
  const perAuthor = new Map();
  const lists = Object.fromEntries(keys.map(k => [k, rank(byTopic[k] || []).filter(v => {
    const a = (v.author || '').toLowerCase(), n = perAuthor.get(a) || 0;
    if (a && n >= MAX_PER_AUTHOR) return false; perAuthor.set(a, n + 1); return true;
  })]));
  const quota = Object.fromEntries(keys.map(k => [k, Math.round(FEED_SIZE * TOPICS[k].weight / total)]));
  let spare = keys.reduce((s, k) => s + Math.max(0, quota[k] - lists[k].length), 0);
  for (const k of keys.slice().sort((a, b) => TOPICS[b].weight - TOPICS[a].weight)) {
    const extra = Math.min(spare, Math.max(0, lists[k].length - quota[k])); quota[k] += extra; spare -= extra;
  }
  const picks = Object.fromEntries(keys.map(k => [k, lists[k].slice(0, quota[k])]));
  // Weighted interleave: always take next from the topic furthest behind its share.
  const out = [], used = Object.fromEntries(keys.map(k => [k, 0]));
  while (out.length < FEED_SIZE) {
    const k = keys.filter(k => used[k] < picks[k].length).sort((a, b) => used[a] / picks[a].length - used[b] / picks[b].length)[0];
    if (!k) break; out.push(picks[k][used[k]++]);
  }
  out.forEach(v => { delete v.tags; delete v.searchTag; delete v.searchQuery; delete v.lang; delete v.region; delete v.aigc; });
  return out;
}

const PER_QUERY = Number(process.env.RESULTS_PER_QUERY || 8);
// how many hashtags and searches each topic gets per fetch (memes and animals get more)
const per = t => Number(process.env.SEARCHES_PER_TOPIC || 0) || t.n || 2;
const POOL_SIZE = Number(process.env.POOL_SIZE || 300); // clips kept across fetches, so the feed keeps growing instead of repeating
const sample = (list, n) => list.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).slice(0, n).map(x => x[1]);
async function fromApify(known = new Set()) {
  const base = { shouldDownloadVideos: false, shouldDownloadCovers: false };
  // two searches: by hashtag, and by keywords (finds clips that use no hashtags at all)
  const [byTag, byQuery] = await Promise.all([
    apify('clockworks~tiktok-scraper', { ...base, hashtags: Object.values(TOPICS).flatMap(t => sample(t.tags, per(t))), resultsPerPage: PER_TAG }),
    apify('clockworks~tiktok-scraper', { ...base, searchQueries: Object.values(TOPICS).flatMap(t => sample(t.queries || [], per(t))), searchSection: '/video', resultsPerPage: PER_QUERY })
      .catch(e => { console.warn('keyword search skipped:', e.message); return []; }),
  ]);
  console.log(`hashtag results: ${byTag.length}, keyword results: ${byQuery.length}`);
  const items = [...byQuery, ...byTag];
  const seen = new Set();
  const vids = items.map(v => ({
    id: String(v.id || idOf(v.webVideoUrl) || ''),
    url: v.webVideoUrl,
    author: v.authorMeta?.name || v.authorMeta?.nickName || '',
    caption: v.text || '',
    cover: v.videoMeta?.coverUrl || '',
    music: v.musicMeta?.musicName || '',
    plays: v.playCount || 0, likes: v.diggCount || 0, comments: v.commentCount || 0, shares: v.shareCount || 0,
    created: v.createTimeISO || null, tags: (v.hashtags || []).map(h => (h.name || h).toString().toLowerCase()),
    searchTag: (v.searchHashtag?.name || (v.searchQuery ? '' : v.input) || '').toString().replace('#', '').toLowerCase(),
    searchQuery: v.searchQuery ? String(v.searchQuery).toLowerCase() : '',
    aigc: !!(v.isAigc || v.isAIGC || v.aigcLabelType || v.AIGCDescription || v.aigcDescription),
    lang: v.textLanguage || '', region: v.locationCreated || v.authorMeta?.region || '', topComments: [] }))
    .filter(v => v.id && !seen.has(v.id) && seen.add(v.id));
  const picked = curate(vids);
  vids.length = 0; vids.push(...picked);
  if (COMMENT_VIDEOS > 0) {
    // in batches, so each Apify run finishes inside its time limit
    const want = vids.filter(v => !known.has(v.id)).slice(0, COMMENT_VIDEOS);
    for (let k = 0; k < want.length; k += 20) {
      try {
        const cs = await apify('clockworks~tiktok-comments-scraper', {
          postURLs: want.slice(k, k + 20).map(v => v.url), commentsPerPost: COMMENTS_EACH });
        for (const c of cs) {
          const v = vids.find(v => v.id === idOf(c.videoWebUrl || c.submittedVideoUrl || ''));
          if (v && c.text) v.topComments.push({ u: c.uniqueId || c.user?.uniqueId || 'user', t: c.text, l: c.diggCount || 0 });
        }
      } catch (e) { console.warn(`comments batch ${k / 20 + 1} skipped:`, e.message); }
    }
    vids.forEach(v => v.topComments.sort((a, b) => b.l - a.l));
    console.log(`comments for ${vids.filter(v => v.topComments.length).length} of ${vids.length} clips`);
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

// Thumbnails are saved into the site (data/covers/<id>.jpg): TikTok's links expire after ~2 days, and the
// launch form needs same-site images to turn a thumbnail into the coin's photo.
export async function saveCovers(videos) {
  await mkdir('data/covers', { recursive: true });
  let saved = 0;
  for (const v of videos) {
    const file = `data/covers/${v.id}.jpg`;
    if (await access(file).then(() => true, () => false)) { v.localCover = file; continue; }
    if (!/^https?:/.test(v.cover || '')) continue;
    try {
      const r = await fetch(v.cover, { headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.tiktok.com/' } });
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) continue;
      await writeFile(file, Buffer.from(await r.arrayBuffer())); v.localCover = file; saved++;
    } catch {}
  }
  const keep = new Set(videos.map(v => `${v.id}.jpg`));
  for (const f of await readdir('data/covers')) if (!keep.has(f)) await unlink(`data/covers/${f}`).catch(() => {});
  console.log(`thumbnails: ${saved} new, ${videos.filter(v => v.localCover).length} of ${videos.length} saved`);
}

// New clips join the clips kept from earlier fetches; each topic keeps its share of POOL_SIZE, newest first.
export function pool(fresh, prev) {
  const keys = Object.keys(TOPICS), total = keys.reduce((s, k) => s + TOPICS[k].weight, 0);
  const now = new Date().toISOString(), byId = new Map(prev.map(v => [v.id, v]));
  fresh.forEach(v => { v.added = byId.get(v.id)?.added || now; if (!v.topComments?.length && byId.get(v.id)) v.topComments = byId.get(v.id).topComments; });
  const ids = new Set(fresh.map(v => v.id));
  const all = [...fresh, ...prev.filter(v => !ids.has(v.id) && TOPICS[v.topic])];
  const out = [];
  for (const k of keys) out.push(...all.filter(v => v.topic === k).slice(0, Math.round(POOL_SIZE * TOPICS[k].weight / total)));
  return out;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain && TOKEN && MIN_MINUTES) {
  const prev = JSON.parse(await readFile('data/trending.json', 'utf8').catch(() => '{}'));
  const age = prev.updated && prev.source === 'apify' ? (Date.now() - Date.parse(prev.updated)) / 60000 : Infinity;
  if (age < MIN_MINUTES) {
    console.log(`Last fetch ${age.toFixed(0)} min ago (< ${MIN_MINUTES}); skipping the fetch, checking thumbnails.`);
    if (prev.videos?.some(v => !v.localCover)) { await saveCovers(prev.videos); await writeFile('data/trending.json', JSON.stringify(prev, null, 1)); }
    process.exit(0);
  }
}
if (process.argv[2] === '--rerank') {
  const d = JSON.parse(await readFile('data/trending.json', 'utf8')); d.videos = curate(d.videos);
  await writeFile('data/trending.json', JSON.stringify(d, null, 1)); console.log('re-ranked', d.videos.length); process.exit(0);
}
if (!isMain) { /* imported for tests */ } else {
const prevData = JSON.parse(await readFile('data/trending.json', 'utf8').catch(() => '{}'));
const fresh = TOKEN ? await fromApify(new Set((prevData.videos || []).map(v => v.id))) : await fromSeed();
if (!fresh.length) { console.error('No videos found; keeping the previous list.'); process.exit(0); }
const videos = TOKEN ? pool(fresh, prevData.videos || []) : fresh;
console.log(`${fresh.length} fetched, ${videos.length} in the feed`);
await saveCovers(videos);
await writeFile('data/trending.json', JSON.stringify({
  updated: new Date().toISOString(), source: TOKEN ? 'apify' : 'seed', videos }, null, 1));
console.log(`Wrote ${videos.length} videos`);
}
