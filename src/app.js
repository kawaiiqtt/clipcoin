import { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import BN from 'bn.js';
import {
  DynamicBondingCurveClient, getPriceFromSqrtPrice, getCurrentPoint, ActivationType, METAPLEX_PROGRAM_ID,
} from '@meteora-ag/dynamic-bonding-curve-sdk';
import CFG from './config.json';
import { suggest } from './ticker.js';
import { initPump, loadPumpCoins, launchPump, pumpQuote, pumpTradeTx, defaultImage } from './pump.js';

// Solana mainnet. The RPC address (e.g. a Helius URL with its key) lives in rpc.json at the site root,
// so it can be changed on GitHub without rebuilding; the public RPC is only a slow fallback.
let RPC = 'https://api.mainnet-beta.solana.com';
let conn = new Connection(RPC, 'confirmed');
async function loadRpc() {
  try {
    const r = (await (await fetch(`rpc.json?t=${Date.now()}`, { cache: 'no-store' })).json()).rpc?.trim();
    if (r && /^https:\/\//.test(r)) {
      const c = new Connection(r, 'confirmed');
      await c.getSlot();                                 // make sure the provider accepts this site before switching
      RPC = r; conn = c; initPump(conn); return true;
    }
  } catch {}
  console.warn('Clipcoin: no RPC set in rpc.json, using the public mainnet RPC (rate-limited).');
  return false;
}
const dbc = new DynamicBondingCurveClient(conn, 'confirmed');
initPump(conn);
const CONFIG = CFG.config ? new PublicKey(CFG.config) : null;
const SUPPLY = 1e9, BASE_DEC = 6;
const NAME_PREFIX = 'Clip ';
const EXPLORER = s => `https://solscan.io/tx/${s}`;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => '&#' + m.charCodeAt(0) + ';');
const num = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n || 0));
const sol = n => n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(4);
const idOf = u => (String(u).match(/\/video\/(\d{8,})/) || [])[1];

let videos = [];          // feed items
const pools = new Map();  // videoId -> { address, account, baseMint, price, mcap, progress }
let poolConfig = null;
let wallet = null, walletPk = null, walletSol = 0;
let cur = null, side = 'b', holding = 0;
let topic = 'all';
const TOPICS = [['all', 'For you'], ['memes', 'Memes'], ['crypto', 'Crypto'], ['animals', 'Animals'], ['news', 'News'], ['facts', 'World facts']];

/* ---------- toast ---------- */
function toast(msg, link) {
  const t = $('toast');
  t.innerHTML = esc(msg) + (link ? ` <a href="${esc(link)}" target="_blank" rel="noopener">View</a>` : '');
  t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 6000);
}

/* ---------- data ---------- */
// A fresh, fully random order on every load (Fisher-Yates), so no two visits start the same.
function shuffle(list) {
  const a = list.slice(), r = new Uint32Array(1);
  for (let i = a.length - 1; i > 0; i--) { crypto.getRandomValues(r); const j = r[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// Clips this device has already watched (3 s on screen) go to the back of the feed, so fresh ones come first.
const SEEN_KEY = 'clipcoin-seen';
const seen = new Set((() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { return []; } })());
function markSeen(id) {
  if (seen.has(id)) return; seen.add(id);
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-3000))); } catch {}
}
// For you leans on memes: every other clip is a meme while memes last.
function memeMix(list) {
  const m = list.filter(v => v.topic === 'memes'), o = list.filter(v => v.topic !== 'memes'), out = [];
  while (m.length || o.length) { if (m.length) out.push(m.shift()); if (o.length) out.push(o.shift()); }
  return out;
}
const unseenFirst = list => [...memeMix(list.filter(v => !seen.has(v.id))), ...memeMix(list.filter(v => seen.has(v.id)))];
let trendingStamp = '';
async function fetchTrending() {
  // the time query skips GitHub's 10-minute cache, so a new list shows up as soon as it's published
  const d = await (await fetch(`data/trending.json?t=${Date.now()}`, { cache: 'no-store' })).json();
  if (d.updated) $('upd').textContent = 'Updated ' + new Date(d.updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d;
}
async function loadTrending() {
  try { const d = await fetchTrending(); trendingStamp = d.updated || ''; return unseenFirst(shuffle(d.videos || [])); } catch { return []; }
}
// Every 3 minutes: if a newer list is out, add its new clips (shuffled) below what's on screen, without moving the viewer.
async function refreshTrending() {
  try {
    const d = await fetchTrending();
    if (!d.updated || d.updated === trendingStamp) return;
    trendingStamp = d.updated;
    const have = new Map(videos.map(v => [v.id, v]));
    for (const n of d.videos || []) { const o = have.get(n.id); if (o) Object.assign(o, { plays: n.plays, likes: n.likes, comments: n.comments, shares: n.shares, topComments: n.topComments?.length ? n.topComments : o.topComments }); }
    const fresh = memeMix(shuffle((d.videos || []).filter(n => !have.has(n.id))));
    if (!fresh.length) return;
    const feed = $('feed');
    for (const v of fresh) {
      videos.push(v); const i = videos.length - 1;
      if ((topic === 'all' || v.topic === topic) && !unavailable.has(v.id) && !feed.querySelector('.empty')) { feed.insertAdjacentHTML('beforeend', clipHTML(v, i)); paintTok(i); }
    }
    observe();
    toast(`${fresh.length} new clip${fresh.length > 1 ? 's' : ''} added to your feed`);
  } catch {}
}

function metadataPda(mint) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('metadata'), METAPLEX_PROGRAM_ID.toBuffer(), mint.toBuffer()], METAPLEX_PROGRAM_ID)[0];
}
function readStr(buf, o) { const n = buf.readUInt32LE(o); return [buf.slice(o + 4, o + 4 + n).toString('utf8').replace(/\0/g, '').trim(), o + 4 + n]; }
function parseMeta(data) { // Metaplex metadata: key(1) updateAuthority(32) mint(32) name symbol uri
  let o = 65, name, symbol, uri;
  [name, o] = readStr(data, o); [symbol, o] = readStr(data, o); [uri] = readStr(data, o);
  return { name, symbol, uri };
}

async function loadPools() {
  if (!CONFIG) return;
  if (!poolConfig) poolConfig = await dbc.state.getPoolConfig(CONFIG);
  const list = await dbc.state.getPoolsByConfig(CONFIG);
  const metas = [];
  for (let i = 0; i < list.length; i += 100)
    metas.push(...await conn.getMultipleAccountsInfo(list.slice(i, i + 100).map(p => metadataPda(p.account.poolState.baseMint))));
  list.forEach((p, i) => {
    if (!metas[i]) return;
    const m = parseMeta(metas[i].data);
    const vid = m.name.startsWith(NAME_PREFIX) ? m.name.slice(NAME_PREFIX.length).trim() : idOf(m.uri);
    if (!vid || m.symbol === 'TEST') return; // skip setup test tokens
    const price = Number(getPriceFromSqrtPrice(p.account.poolState.sqrtPrice, BASE_DEC, 9));
    const raised = Number(p.account.poolState.quoteReserve) / LAMPORTS_PER_SOL;
    const target = Number(poolConfig.migrationQuoteThreshold) / LAMPORTS_PER_SOL;
    const prev = pools.get(vid);
    // if two pools exist for one clip, keep the one with more SOL in it
    if (prev && prev.address.toBase58() !== p.publicKey.toBase58() && prev.raised > raised) return;
    pools.set(vid, { kind: 'meteora', address: p.publicKey, account: p.account, baseMint: p.account.poolState.baseMint, symbol: m.symbol, uri: m.uri,
      price, mcap: price * SUPPLY, raised, progress: Math.min(1, raised / target), migrated: !!p.account.poolState.isMigrated });
    if (!videos.some(v => v.id === vid)) {
      const a = (m.uri.match(/@([^/]+)/) || [])[1] || '';
      videos.push({ id: vid, url: m.uri, author: a, caption: '', plays: 0, likes: 0, comments: 0, shares: 0, topComments: [], onchainOnly: true });
    }
  });
}
// pump.fun coins launched from Clipcoin. They take priority over the older Meteora tokens for the same clip.
async function loadPump() {
  const coins = await loadPumpCoins(conn);
  const best = new Map();
  for (const c of coins) if (!best.has(c.vid) || best.get(c.vid).raised < c.raised) best.set(c.vid, c);
  for (const [vid, c] of best) {
    pools.set(vid, c);
    if (!videos.some(v => v.id === vid))
      videos.push({ id: vid, url: `https://www.tiktok.com/video/${vid}`, author: '', caption: c.name || '', plays: 0, likes: 0, comments: 0, shares: 0, topComments: [], onchainOnly: true });
  }
}
async function loadAll() {
  await Promise.all([loadPools().catch(e => console.error('meteora', e)), Promise.resolve()]);
  await loadPump().catch(e => console.error('pump', e));
}

/* ---------- feed ---------- */
const heart = '<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.6 4.5c2.1 0 3.5 1.2 4.4 2.6h2c.9-1.4 2.3-2.6 4.4-2.6 3.6 0 5.7 3.8 4.2 7.2C19.5 16.4 12 21 12 21z"/></svg>';
const bub = '<svg viewBox="0 0 24 24"><path d="M12 3C6.5 3 2 6.8 2 11.5c0 2.4 1.2 4.6 3.1 6.1L4 21l4.2-1.9c1.2.4 2.5.6 3.8.6 5.5 0 10-3.8 10-8.5S17.5 3 12 3z"/></svg>';
const shr = '<svg viewBox="0 0 24 24"><path d="M14 4v4C7 9 4 13 3 19c2.5-3.5 6-5 11-5v4l7-7-7-7z"/></svg>';

function goTo(el, smooth) {
  if (!el) return;
  const feed = $('feed'); feed.scrollTo({ top: el.offsetTop - feed.offsetTop, behavior: smooth ? 'smooth' : 'auto' });
}
function renderTopics() {
  const have = new Set(videos.map(v => v.topic));
  $('topics').innerHTML = TOPICS.filter(([k]) => k === 'all' || have.has(k))
    .map(([k, l]) => `<button data-t="${k}" class="${k === topic ? 'on' : ''}" aria-pressed="${k === topic}">${l}</button>`).join('');
}
function clipHTML(v, i) {
  return `<article class="clip" data-i="${i}">
    <div class="player" data-id="${esc(v.id)}">${v.localCover || v.cover ? `<img src="${esc(v.localCover || v.cover)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<button class="shield" data-a="tap" aria-label="Play or pause"></button></div>
    <div class="tok"><div class="t"></div><button class="cta" data-a="trade"></button></div>
    <div class="meta">
      <div class="who"><b>@${esc(v.author || 'tiktok')}</b>${v.caption ? `<p>${esc(v.caption.slice(0, 160))}</p>` : ''}</div>
      ${v.topComments?.[0] ? `<button class="peek" data-a="cm"><b>${esc(v.topComments[0].u)}</b> ${esc(v.topComments[0].t.slice(0, 120))}</button>` : ''}
      <div class="stats-row">
        ${v.plays ? `<span class="views">${num(v.plays)} views</span>` : ''}${v.likes ? `<span>${heart}${num(v.likes)}</span>` : ''}
        <button class="pill" data-a="cm">${bub}${v.comments ? num(v.comments) : 'Comments'}</button>
        <button class="pill" data-a="share">${shr}Share</button>
        <button data-a="skip" title="Hide this clip if it won't play">Skip</button>
      </div>
    </div>
  </article>`;
}
function renderFeed() {
  const feed = $('feed');
  renderTopics();
  const shown = videos.map((v, i) => [v, i]).filter(([v]) => (topic === 'all' || v.topic === topic) && (!unavailable.has(v.id) || pools.has(v.id)));
  if (!shown.length) {
    feed.innerHTML = `<section class="empty"><h2>No clips yet</h2><p>The trending list fills in automatically once the refresh job has a data source. You can launch any TikTok right now: paste its link with <b>Add clip</b> above.</p></section>`;
    return;
  }
  feed.innerHTML = shown.map(([v, i]) => clipHTML(v, i)).join('');
  shown.forEach(([, i]) => paintTok(i));
  feed.scrollTop = 0;
  observe();
}

function paintTok(i) {
  const v = videos[i], el = document.querySelector(`.clip[data-i="${i}"] .tok`); if (!el) return;
  const p = pools.get(v.id), t = el.querySelector('.t'), b = el.querySelector('.cta');
  if (!p) {
    t.innerHTML = `<strong>Not launched yet</strong>Launch this clip as a coin on pump.fun`;
    b.textContent = 'Launch'; b.className = 'cta new';
  } else {
    t.innerHTML = `<strong>$${esc(p.symbol)} · ${sol(p.mcap)} SOL mcap${p.kind === 'pump' ? ' <span class="pf">pump.fun</span>' : ''}</strong><span class="bar"><i style="width:${(p.progress * 100).toFixed(1)}%"></i></span>${(p.progress * 100).toFixed(1)}% ${p.complete ? 'graduated' : 'of curve filled'}`;
    b.textContent = 'Trade'; b.className = 'cta';
  }
}

// Only the clip on screen gets a live TikTok player; others are torn down to save memory.
// Playback: every clip autoplays when it scrolls into view. Browsers only allow sound after the
// viewer taps once, so the first tap on "Tap for sound" turns audio on for the rest of the session.
let io, active = null;
let soundOn = false; // browsers need a fresh tap for sound on every page load
function tell(frame, type, value) {
  frame?.contentWindow?.postMessage({ 'x-tiktok-player': true, type, value }, 'https://www.tiktok.com');
}
function startPlayback(frame) {
  // The player ignores commands until it is ready, so repeat a few times after load.
  [0, 400, 1200, 2500].forEach(ms => setTimeout(() => {
    if (frame !== active) return;
    tell(frame, soundOn ? 'unMute' : 'mute'); tell(frame, 'play');
  }, ms));
}
function paintSound() { $('sound').hidden = soundOn; }

// Some clips can't be embedded (creator turned embedding off, deleted, private or region-blocked).
// TikTok's player tells the page through postMessage; when a clip errors, or never becomes ready,
// Clipcoin skips it and remembers it on this device.
const UNAVAIL_KEY = 'clipcoin-unavailable';
let unavailable = new Set();
try { unavailable = new Set(JSON.parse(localStorage.getItem(UNAVAIL_KEY) || '[]')); } catch {}
const readyFrames = new WeakSet(), playingFrames = new WeakSet();
let playerTalks = false; // only trust the watchdog once some clip has reported ready in this session
function markUnavailable(frame, why, remember = false) {
  const clip = frame?.closest('.clip'); if (!clip || clip.dataset.gone) return;
  const id = clip.querySelector('.player').dataset.id;
  clip.dataset.gone = '1';
  if (remember) { unavailable.add(id); try { localStorage.setItem(UNAVAIL_KEY, JSON.stringify([...unavailable].slice(-500))); } catch {} }
  if (frame === active) {
    if (why === 'skipped by viewer') toast('Clip hidden');
    const next = clip.nextElementSibling;
    setTimeout(() => { goTo(next, true); setTimeout(() => clip.remove(), 900); }, 1200);
  } else clip.remove();
  if (new URLSearchParams(location.search).has('debug')) console.log('unavailable', id, why);
}
// Errors: permanent ones (unavailable, deleted, private, region or embed blocked) skip the clip and are remembered;
// temporary ones (rate limits, network) reload the player once and never hide the clip; unclear ones skip for this visit.
const PERMANENT = /UNAVAILABLE|NOT_?FOUND|DELETED|REMOVED|PRIVATE|BAN|EMBED|REGION|NOT_?ALLOWED|FORBIDDEN|AUDIT|REVIEW/i;
const TEMPORARY = /TOO_MANY|RATE|NETWORK|TIMEOUT|OFFLINE|BUSY|SERVER/i;
const errState = new WeakMap(); // frame -> { type, timer, retried }
function onPlayerError(frame, d) {
  const st = errState.get(frame) || {}; errState.set(frame, st);
  const type = d.type === 'onPlayerError' ? String(d.value?.errorType || d.value?.errorCode || '') : '';
  if (type) st.type = type;
  clearTimeout(st.timer);
  // wait briefly: a bare onError is usually followed by onPlayerError with the details
  st.timer = setTimeout(() => {
    if (!frame.isConnected) return;
    if (TEMPORARY.test(st.type || '')) {
      if (st.retried) return; // leave it: the viewer can tap play or open in TikTok
      st.retried = true; st.type = '';
      setTimeout(() => { if (frame.isConnected) frame.src = frame.src; }, 4000);
      return;
    }
    markUnavailable(frame, 'error ' + (st.type || 'unknown'), PERMANENT.test(st.type || ''));
  }, 800);
}
// While TikTok's player loads (or sits on its white "Please wait..." security check) our cover shows the
// thumbnail and a spinner. No "ready" within 10 s: offer "tap to try again" instead of dropping the clip,
// since TikTok's check can stall every clip at once. Real player errors still skip a clip (onPlayerError).
function watchdog(frame) {
  const pl = frame.closest('.player');
  pl?.classList.add('loading'); pl?.classList.remove('slow');
  setTimeout(() => {
    if (!frame.isConnected || readyFrames.has(frame) || playingFrames.has(frame)) return;
    if (!playerTalks) { pl.classList.remove('loading'); return; }    // this browser never reports ready: show the player as is
    pl.classList.add('slow');
  }, 10000);
}
function retryPlayer(frame) {
  frame.src = frame.src.replace(/&retry=\d+/, '') + `&retry=${Date.now()}`;
  watchdog(frame);
}
function playerUp(frame) { frame.closest('.player')?.classList.remove('loading', 'slow'); }
addEventListener('message', e => {
  if (e.origin !== 'https://www.tiktok.com') return;
  let d = e.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
  if (!d?.['x-tiktok-player']) return;
  const frame = [...document.querySelectorAll('.player iframe')].find(f => f.contentWindow === e.source);
  if (new URLSearchParams(location.search).has('debug')) console.log('tiktok player', d.type, d.value);
  if (!frame) return;
  if (d.type === 'onPlayerReady') { playerTalks = true; readyFrames.add(frame); playerUp(frame); if (frame === active) startPlayback(frame); }
  if (d.type === 'onStateChange' && d.value === 1 || d.type === 'onCurrentTime') { playingFrames.add(frame); playerUp(frame); }
  // paused for any reason: cover TikTok's 'watch more on TikTok' screen with our own paused look
  if (d.type === 'onStateChange' && (d.value === 1 || d.value === 2)) frame.closest('.player')?.classList.toggle('paused', d.value === 2);
  if (d.type === 'onError' || d.type === 'onPlayerError') onPlayerError(frame, d);
  if (d.type === 'onMute' && frame === active && d.value === false && !soundOn) { soundOn = true; paintSound(); } // viewer unmuted inside the player
});
function observe() {
  io?.disconnect();
  io = new IntersectionObserver(es => es.forEach(e => {
    const pl = e.target.querySelector('.player'), id = pl.dataset.id;
    if (e.isIntersecting && e.intersectionRatio > 0.6) {
      let f = pl.querySelector('iframe');
      if (!f) {
        pl.insertAdjacentHTML('beforeend',
          `<iframe src="https://www.tiktok.com/player/v1/${encodeURIComponent(id)}?autoplay=1&loop=1&music_info=0&description=0&rel=0&native_context_menu=0&closed_caption=0&controls=1&progress_bar=1&play_button=0&volume_control=0&fullscreen_button=0&timestamp=0" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen title="TikTok video"></iframe>`);
        f = pl.querySelector('iframe');
        f.addEventListener('load', () => startPlayback(f));
        watchdog(f);
      }
      active = f; startPlayback(f);
      setTimeout(() => { if (active === f) markSeen(id); }, 3000);
    } else {
      const f = pl.querySelector('iframe');
      if (f) { if (f === active) active = null; f.remove(); pl.classList.remove('paused', 'loading', 'slow'); }
    }
  }), { threshold: [0, 0.6] });
  document.querySelectorAll('.clip').forEach(c => io.observe(c));
}
$('sound').onclick = () => {
  soundOn = true;
  paintSound(); if (active) { tell(active, 'unMute'); tell(active, 'play'); }
};
paintSound();

/* ---------- wallet ---------- */
// Phantom only. Without it: phones open Clipcoin inside the Phantom app (its browser can connect);
// computers go to Phantom's download page.
function provider() { const p = window.phantom?.solana; return p?.isPhantom ? p : null; }
const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
async function connect() {
  const p = provider();
  if (!p) {
    if (isPhone()) { location.href = `https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin)}`; }
    else { toast('Install the Phantom extension, then reload this page', 'https://phantom.com/download'); window.open('https://phantom.com/download', '_blank', 'noopener'); }
    return false;
  }
  try {
    const r = await p.connect(); wallet = p; walletPk = new PublicKey((r?.publicKey || p.publicKey).toString());
    await refreshWallet(); return true;
  } catch { toast('Wallet connection cancelled'); return false; }
}
async function refreshWallet() {
  if (!walletPk) { $('wal').textContent = 'Connect Phantom'; return; }
  walletSol = (await conn.getBalance(walletPk)) / LAMPORTS_PER_SOL;
  $('wal').textContent = `${walletPk.toBase58().slice(0, 4)}… · ${walletSol.toFixed(2)} SOL`;
}
// Phantom signs first (its security checks need an unsigned transaction); extra signers, like a new coin's mint key, sign after.
// With no extra signers Phantom sends the transaction itself (signAndSendTransaction), as Phantom recommends.
async function sendTx(tx, extraSigners = []) {
  tx.feePayer = walletPk;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  let sig;
  if (!extraSigners.length && wallet.signAndSendTransaction) {
    const r = await wallet.signAndSendTransaction(tx);
    sig = r?.signature ?? r;
  } else {
    const signed = await wallet.signTransaction(tx);
    if (extraSigners.length) signed.partialSign(...extraSigners);
    sig = await conn.sendRawTransaction(signed.serialize(), { skipPreflight: false });
  }
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  return sig;
}

/* ---------- trade sheet ---------- */
const trade = $('trade'), cmts = $('cmts'), scrim = $('scrim');
function open(s) { s.classList.add('on'); scrim.classList.add('on'); }
function close() { [trade, cmts, $('launch')].forEach(s => s.classList.remove('on')); scrim.classList.remove('on'); cur = null; }

async function loadHolding() {
  holding = 0; const p = cur && pools.get(cur.id);
  if (!walletPk || !p) return;
  const r = await conn.getParsedTokenAccountsByOwner(walletPk, { mint: p.baseMint });
  holding = r.value.reduce((s, a) => s + Number(a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
}

async function paintTrade() {
  const v = cur, p = pools.get(v.id);
  $('tt').textContent = `$${p.symbol}` + (p.name ? ` · ${p.name}` : v.author ? ` · @${v.author}` : '');
  $('st').innerHTML = [
    ['Market cap', p ? sol(p.mcap) + ' SOL' : '—'],
    ['Curve filled', p ? (p.progress * 100).toFixed(1) + '%' : '0%'],
    ['You hold', walletPk ? num(holding) : '—']].map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('');
  $('tb').classList.toggle('on', side === 'b'); $('ts').classList.toggle('on', side === 's');
  $('ts').disabled = false;
  $('al').textContent = side === 'b' ? 'Amount in SOL' : 'Amount in tokens';
  $('pre').innerHTML = (side === 'b' ? (p.kind === 'pump' ? ['0.01', '0.05', '0.1', '0.25'] : ['0.05', '0.1', '0.5', '1']) : ['25%', '50%', '100%'])
    .map(x => `<button data-p="${x}">${side === 'b' ? x + ' SOL' : x}</button>`).join('');
  $('go').className = 'go ' + side;
  $('go').textContent = !walletPk ? 'Connect Phantom' : p.complete ? 'Graduated to PumpSwap' : side === 'b' ? 'Buy' : 'Sell';
  if (p.complete) $('go').disabled = true;
  $('pl').innerHTML = p.kind === 'pump'
    ? `pump.fun coin <a href="https://pump.fun/coin/${p.mint.toBase58()}" target="_blank" rel="noopener">${p.mint.toBase58().slice(0, 6)}…</a> · <a href="${esc(p.metaUri)}" target="_blank" rel="noopener">coin details</a>`
    : p ? `Pool <a href="https://explorer.solana.com/address/${p.address.toBase58()}?cluster=devnet" target="_blank" rel="noopener">${p.address.toBase58().slice(0, 6)}…</a> · mint <a href="https://explorer.solana.com/address/${p.baseMint.toBase58()}?cluster=devnet" target="_blank" rel="noopener">${p.baseMint.toBase58().slice(0, 6)}…</a>` : '';
  quote();
  loadTrades(p);
}

async function loadTrades(p) {
  const box = $('trades'); box.innerHTML = '';
  if (!p) return;
  try {
    const sigs = await conn.getSignaturesForAddress(p.address, { limit: 8 });
    if (cur && pools.get(cur.id) === p)
      box.innerHTML = '<h3>Recent activity</h3>' + sigs.map(s => `<div><span>${s.blockTime ? new Date(s.blockTime * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span><span class="${s.err ? 'down' : 'up'}">${s.err ? 'failed' : 'confirmed'}</span><a href="${EXPLORER(s.signature)}" target="_blank" rel="noopener">${s.signature.slice(0, 8)}…</a></div>`).join('');
  } catch {}
}

let qTimer;
function quote() {
  clearTimeout(qTimer);
  qTimer = setTimeout(async () => {
    const v = parseFloat($('amt').value) || 0, p = pools.get(cur?.id), q = $('quote'), go = $('go');
    go.disabled = !!walletPk && !(v > 0);
    if (!v) { q.textContent = ''; return; }
    if (side === 'b' && walletPk && v > walletSol) { q.textContent = 'Not enough SOL'; go.disabled = true; return; }
    if (side === 's' && v > holding) { q.textContent = 'You do not hold that many'; go.disabled = true; return; }
    if (!p || p.complete) return;
    try {
      if (p.kind === 'pump') {
        const r = await pumpQuote(p.mint, walletPk || p.mint, side, v);
        q.textContent = side === 'b' ? `≈ ${num(r.out)} tokens (${(r.out / SUPPLY * 100).toFixed(2)}% of supply), 2% slippage limit` : `≈ ${sol(r.out)} SOL, 2% slippage limit`;
        return;
      }
      const r = await getQuote(p, v);
      const out = side === 'b' ? Number(r.outputAmount) / 10 ** BASE_DEC : Number(r.outputAmount) / LAMPORTS_PER_SOL;
      q.textContent = side === 'b' ? `≈ ${num(out)} tokens (${(out / SUPPLY * 100).toFixed(2)}% of supply), 1% slippage limit`
        : `≈ ${sol(out)} SOL, 1% slippage limit`;
    } catch (e) { q.textContent = 'Quote unavailable: ' + e.message; }
  }, 200);
}
async function getQuote(p, v) {
  const fresh = await dbc.state.getPool(p.address);
  const amountIn = side === 'b' ? new BN(Math.round(v * LAMPORTS_PER_SOL)) : new BN(Math.round(v * 10 ** BASE_DEC));
  const currentPoint = await getCurrentPoint(conn, poolConfig.activationType ?? ActivationType.Slot);
  const r = dbc.pool.swapQuote({ virtualPool: fresh, config: poolConfig, swapBaseForQuote: side === 's', amountIn,
    slippageBps: 100, hasReferral: false, currentPoint });
  return { ...r, amountIn };
}

async function execute() {
  if (!walletPk) { if (await connect()) paintTrade(); return; }
  const v = parseFloat($('amt').value) || 0; if (!v) return;
  const p = pools.get(cur.id), go = $('go');
  go.disabled = true; const label = go.textContent; go.textContent = 'Approve in wallet…';
  try {
    let sig;
    if (p.kind === 'pump') {
      sig = await sendTx(await pumpTradeTx(p.mint, walletPk, side, v));
      toast(side === 'b' ? 'Buy confirmed' : 'Sell confirmed', EXPLORER(sig));
    } else {
      const q = await getQuote(p, v);
      const tx = await dbc.pool.swap({ owner: walletPk, pool: p.address, amountIn: q.amountIn,
        minimumAmountOut: q.minimumAmountOut, swapBaseForQuote: side === 's', referralTokenAccount: null });
      sig = await sendTx(tx);
      toast(side === 'b' ? 'Buy confirmed' : 'Sell confirmed', EXPLORER(sig));
    }
    await loadAll(); await refreshWallet(); await loadHolding();
    const i = videos.indexOf(cur); if (i >= 0) paintTok(i);
    paintTrade();
  } catch (e) {
    console.error(e);
    const m = String(e?.message || e);
    toast(/insufficient|0x1\b/i.test(m) ? 'Not enough SOL in your wallet' : /reject|cancel|denied/i.test(m) ? 'Cancelled in wallet' : 'Transaction failed: ' + m.slice(0, 120));
  } finally { go.disabled = false; go.textContent = label; }
}

/* ---------- launch sheet (pump.fun style) ---------- */
let launchImage = null, launchVideo = null;
// The coin's photo: the clip's own thumbnail, cropped square (pump.fun shows coins square).
// Saved thumbnails are on this site; a TikTok link only works if TikTok allows the browser to read it.
async function thumbImage(v) {
  for (const src of [v.localCover, v.cover].filter(Boolean)) {
    try {
      const blob = await (await fetch(src, { mode: 'cors', referrerPolicy: 'no-referrer' })).blob();
      if (!/^image\//.test(blob.type)) continue;
      const img = await createImageBitmap(blob);
      const s = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 512;
      // tall thumbnails: take the square a little above the middle, where faces and subjects usually are
      c.getContext('2d').drawImage(img, (img.width - s) / 2, Math.max(0, (img.height - s) * 0.4), s, s, 0, 0, 512, 512);
      return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    } catch {}
  }
  return null;
}
async function setLaunchImage(blob) {
  launchImage = blob;
  const u = URL.createObjectURL(blob); $('limg').style.backgroundImage = `url("${u}")`; $('limg').classList.add('has');
}
// The launch form. From "Add clip" it starts empty with a link field on top; pasting a link fills it in.
async function openLaunch(v, fromAdd = false) {
  $('laddrow').hidden = !fromAdd; $('lfeed').hidden = !fromAdd;
  if (!fromAdd) return fillLaunch(v).then(() => open($('launch')));
  launchVideo = null; $('llink').value = ''; $('llerr').textContent = '';
  ['lname', 'lsym', 'ldesc', 'lweb', 'lx', 'ltg'].forEach(k => ($(k).value = '')); $('lsugg').innerHTML = ''; $('lvid').textContent = '';
  $('lbuy').value = '0.01'; $('lstep').textContent = ''; $('limg').style.backgroundImage = ''; $('limg').classList.remove('has'); launchImage = null;
  $('lgo').disabled = true; $('lgo').textContent = 'Paste a link to start';
  open($('launch')); setTimeout(() => $('llink').focus({ preventScroll: true }), 260);
}
async function fillLaunch(v) {
  launchVideo = v;
  const sg = suggest(v.caption || '', v.author || '', { topic: v.topic, comments: v.topComments || [] });
  const name = sg.name;
  $('lname').value = name; $('lsym').value = sg.tickers[0]; delete $('lsym').dataset.edited;
  $('lsugg').innerHTML = sg.tickers.map(t => `<button type="button" data-tk="${esc(t)}">$${esc(t)}</button>`).join('');
  $('lweb').value = clipLink(v.id); $('ldesc').value = (v.caption || '').replace(/#\S+/g, '').trim().slice(0, 300);
  $('lx').value = ''; $('ltg').value = ''; $('lbuy').value = '0.01'; $('lfile').value = '';
  $('lvid').textContent = v.author ? `From @${v.author}'s TikTok` : 'From this TikTok';
  $('lstep').textContent = ''; $('lgo').disabled = false; $('lgo').textContent = walletPk ? 'Launch coin' : 'Connect Phantom';
  await setLaunchImage(await thumbImage(v) || await defaultImage(name, v.author));
}
// Put a pasted clip at the top of the feed (or find it there) and return it.
function addPasted(u, id) {
  let i = videos.findIndex(v => v.id === id);
  if (i < 0) { videos.unshift({ id, url: u, author: (u.match(/@([^/?]+)/) || [])[1] || '', caption: '', plays: 0, likes: 0, comments: 0, shares: 0, topComments: [] }); i = 0; }
  unavailable.delete(id); topic = 'all';
  return videos[i];
}
let linkTimer;
$('llink').oninput = () => { clearTimeout(linkTimer); linkTimer = setTimeout(readLink, 250); };
async function readLink() {
  const u = $('llink').value.trim(), id = idOf(u);
  if (!u) return;
  if (!id) { $('llerr').textContent = 'Paste the full video link, like tiktok.com/@name/video/123… (open short vm.tiktok links in a browser first to get it)'; return; }
  if (launchVideo?.id === id) return;
  $('llerr').textContent = 'Loading clip…';
  const v = addPasted(u, id);
  if (!v.caption) await fillFromOembed(v);
  if ($('llink').value.trim() !== u) return;                 // the link changed while loading
  renderFeed();
  if (pools.get(id)) {
    $('llerr').innerHTML = 'This clip is already a coin. <button type="button" id="ltrade">Trade it</button>';
    $('ltrade').onclick = () => { close(); goTo(document.querySelector(`.clip[data-i="${videos.indexOf(v)}"]`)); openCoin(v); };
    $('lgo').disabled = true; $('lgo').textContent = 'Already launched'; return;
  }
  $('llerr').textContent = '';
  await fillLaunch(v);
}
$('lfeed').onclick = () => {
  const u = $('llink').value.trim(), id = idOf(u);
  if (!id) { $('llerr').textContent = 'Paste a TikTok video link first'; return; }
  const v = addPasted(u, id); renderFeed(); close();
  goTo(document.querySelector(`.clip[data-i="${videos.indexOf(v)}"]`)); toast('Added to the feed');
};
$('lfile').onchange = async () => {
  const f = $('lfile').files[0]; if (!f) return;
  if (!/^image\/(png|jpe?g|gif|webp)$/.test(f.type)) return toast('Use a PNG, JPG, GIF or WebP image');
  if (f.size > 4 * 1024 * 1024) return toast('Image must be under 4 MB');
  setLaunchImage(f);
};
$('lsugg').onclick = e => { const t = e.target.closest('[data-tk]')?.dataset.tk; if (t) { $('lsym').value = t; $('lsym').dataset.edited = '1'; } };
$('lsym').oninput = () => { $('lsym').dataset.edited = '1'; $('lsym').value = $('lsym').value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 10); };
$('lform').onsubmit = async e => {
  e.preventDefault();
  if (!walletPk) { if (await connect()) $('lgo').textContent = 'Launch coin'; return; }
  const form = { name: $('lname').value.trim(), symbol: $('lsym').value.trim(), description: $('ldesc').value.trim(),
    twitter: $('lx').value.trim(), telegram: $('ltg').value.trim(),
    // the website is always the clip's own Clipcoin page and can't be changed
    website: clipLink(launchVideo.id), buy: parseFloat($('lbuy').value) || 0 };
  if (!form.name || !form.symbol) return toast('Add a name and ticker');
  if (form.buy <= 0) return toast('Set a first buy above 0 SOL');
  if (form.buy + 0.03 > walletSol) return toast('Not enough SOL in your wallet');
  const go = $('lgo'); go.disabled = true;
  try {
    const r = await launchPump({ conn, rpc: RPC, wallet, walletPk, video: { id: launchVideo.id, url: launchVideo.url || `https://www.tiktok.com/video/${launchVideo.id}` },
      form, image: launchImage, sendTx, Keypair, onStep: m => { $('lstep').textContent = m; go.textContent = 'Working…'; } });
    $('lstep').textContent = 'Launched. Finding your coin…';
    for (let i = 0; i < 6 && !(pools.get(launchVideo.id)?.kind === 'pump'); i++) { await new Promise(r => setTimeout(r, 2500)); await loadAll(); }
    await refreshWallet();
    const i = videos.indexOf(launchVideo); if (i >= 0) paintTok(i);
    if ($('lfeed').hidden === false) goTo(document.querySelector(`.clip[data-i="${i}"]`));
    close(); toast(`$${form.symbol} is live on pump.fun`, `https://pump.fun/coin/${r.mint.toBase58()}`);
  } catch (err) {
    console.error(err);
    const m = String(err?.message || err);
    $('lstep').textContent = /reject|cancel|denied/i.test(m) ? 'Cancelled in wallet. Nothing was launched.' : 'Launch failed: ' + m.slice(0, 140);
  } finally { go.disabled = false; go.textContent = 'Launch coin'; }
};

/* ---------- events ---------- */
$('feed').addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const v = videos[b.closest('.clip').dataset.i];
  if (b.dataset.a === 'cm') {
    $('ct').textContent = v.comments ? `${num(v.comments)} comments` : 'Comments';
    $('cml').innerHTML = (v.topComments?.length ? v.topComments.map(m => `<div><b>${esc(m.u)}</b>${esc(m.t)}<br><small>♥ ${num(m.l)}</small></div>`).join('')
      : '<p class="muted">Top comments appear here after the next trending refresh.</p>')
      + `<p><a href="${esc(v.url || `https://www.tiktok.com/video/${v.id}`)}" target="_blank" rel="noopener">Read all comments on TikTok</a></p>`;
    open(cmts);
  }
  // Taps on the video land on our shield, never on TikTok's player (whose buttons and links open TikTok).
  if (b.dataset.a === 'tap') {
    const pl = b.closest('.player'), f = pl.querySelector('iframe'); if (!f) return;
    if (pl.classList.contains('slow')) { if (!soundOn) { soundOn = true; paintSound(); } retryPlayer(f); return; }
    if (pl.classList.contains('loading')) { if (!soundOn) { soundOn = true; paintSound(); } return; }
    if (!soundOn) { soundOn = true; paintSound(); tell(f, 'unMute'); tell(f, 'play'); pl.classList.remove('paused'); return; }
    const pause = !pl.classList.contains('paused');
    tell(f, pause ? 'pause' : 'play'); pl.classList.toggle('paused', pause);
    return;
  }
  if (b.dataset.a === 'skip') {
    const clip = b.closest('.clip'), f = clip.querySelector('iframe');
    if (f) { active = f; markUnavailable(f, 'skipped by viewer', true); }
    else { goTo(clip.nextElementSibling, true); unavailable.add(v.id); try { localStorage.setItem(UNAVAIL_KEY, JSON.stringify([...unavailable])); } catch {} setTimeout(() => clip.remove(), 900); }
    return;
  }
  if (b.dataset.a === 'share') {   // copy this clip's Clipcoin link; never leave the site
    e.preventDefault(); e.stopPropagation();
    const link = clipLink(v.id);
    copyText(link).then(ok => toast(ok ? 'Link copied: share this clip on Clipcoin' : `Copy this link: ${link}`));
    return;
  }
  if (b.dataset.a === 'trade') {
    return openCoin(v);
  }
});
$('topics').onclick = e => { const t = e.target.closest('[data-t]')?.dataset.t; if (t && t !== topic) { topic = t; renderFeed(); } };
$('scrim').onclick = close; document.querySelectorAll('[data-close]').forEach(b => (b.onclick = close));
addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
$('amt').oninput = quote;
$('tb').onclick = () => { side = 'b'; $('amt').value = '0.1'; paintTrade(); };
$('ts').onclick = () => { side = 's'; $('amt').value = holding ? String(Math.floor(holding / 2)) : ''; paintTrade(); };
$('pre').onclick = e => { const x = e.target.dataset.p; if (!x) return; $('amt').value = x.endsWith('%') ? String(Math.floor(holding * parseInt(x) / 100)) : x; quote(); };
$('go').onclick = execute;
$('wal').onclick = async () => { if (!walletPk) await connect(); else { await refreshWallet(); toast(`Wallet balance: ${sol(walletSol)} SOL`); } };
$('addbtn').onclick = () => openLaunch(null, true);
// Fill in a pasted clip's caption, author and cover from TikTok's public oEmbed (allowed from browsers).
async function fillFromOembed(v) {
  try {
    const o = await (await fetch('https://www.tiktok.com/oembed?url=' + encodeURIComponent(v.url || `https://www.tiktok.com/video/${v.id}`))).json();
    if (!v.caption && o.title) v.caption = o.title;
    if (!v.author && o.author_unique_id) v.author = o.author_unique_id;
    if (!v.cover && o.thumbnail_url) v.cover = o.thumbnail_url;
    return true;
  } catch { return false; }
}
// Open a clip's coin: trade it if it's launched, otherwise the launch form.
async function openCoin(v) {
  cur = v;
  if (!pools.get(v.id)) return openLaunch(v);
  side = 'b'; $('amt').value = pools.get(v.id).kind === 'pump' ? '0.05' : '0.1'; open(trade); await loadHolding(); paintTrade();
}

// A clip's own Clipcoin page: opens the site on that clip (shared links and the coin's website).
const clipLink = id => `${location.origin}${location.pathname}?v=${id}`;
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0';
  document.body.append(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); return ok;
}

// Phones keep old copies of the site. When a newer build is live, reload once onto it.
const MY_BUILD = (document.currentScript?.src.match(/[?&]v=([a-z0-9]+)/) || [])[1] || '';
async function checkForUpdate() {
  if (!MY_BUILD) return;
  try {
    const html = await (await fetch(`${location.pathname}?fresh=${Date.now()}`, { cache: 'no-store' })).text();
    const live = (html.match(/app\.js\?v=([a-z0-9]+)/) || [])[1];
    if (live && live !== MY_BUILD && sessionStorage.getItem('clipcoin-reloaded') !== live) {
      sessionStorage.setItem('clipcoin-reloaded', live); location.reload();
    }
  } catch {}
}
checkForUpdate();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });

/* ---------- start ---------- */
(async () => {
  await loadRpc();
  videos = await loadTrending();
  try { await loadAll(); } catch (e) { console.error(e); toast('Solana is not responding right now. Prices will update when it is back.'); }
  renderFeed();
  // shared link: ?v=<id> (or the older #<id>) opens on that clip, even if it isn't in today's feed
  const h = new URLSearchParams(location.search).get('v') || location.hash.slice(1);
  if (/^\d{6,}$/.test(h || '')) {
    let i = videos.findIndex(v => v.id === h);
    if (i < 0) { videos.unshift({ id: h, url: `https://www.tiktok.com/video/${h}`, author: '', caption: '', plays: 0, likes: 0, comments: 0, shares: 0, topComments: [] }); i = 0; }
    unavailable.delete(h); topic = 'all'; renderFeed();
    if (i > 0) goTo(document.querySelector(`.clip[data-i="${i}"]`));
  }
  provider()?.connect?.({ onlyIfTrusted: true }).then(r => { wallet = provider(); walletPk = new PublicKey((r?.publicKey || wallet.publicKey).toString()); refreshWallet(); }).catch(() => {});
  setInterval(async () => { try { await loadAll(); videos.forEach((_, i) => paintTok(i)); } catch {} }, 20000);
  setInterval(refreshTrending, 10 * 60 * 1000);
})();
