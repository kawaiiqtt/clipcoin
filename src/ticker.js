// Suggests a coin name and tickers from what a clip is about.
// Each word in the caption is scored: names and brands, $cashtags, words the hashtags and top comments repeat,
// and uncommon words score high; filler, generic topic words and everyday English score low.
// Neighbouring strong words make a phrase ("hunter eyes" -> HUNTEREYES / "Hunter Eyes").
// Shared by the app and its test.
const FILLER = new Set(('fyp fy fypage fypシ viral foryou foryoupage foryourpage viralvideo viralvideos goviral trending trend tiktok ' +
  'blowthisup xyzbca zyxcba explore explorepage capcut duet stitch reels repost original video videos clip clips funnyvideos ' +
  'memesdaily relatable relateable parati paratii comment comments edit edits pfy foruyou blowup fyppp fypp giftok greenscreen ' +
  'follow like share subscribe part pt').split(' '));
// Words that only say which topic a clip is in: too generic for a coin of its own.
const GENERIC = new Set(('news breaking breakingnews update updates latest latestnews headline headlines today tonight report live world ' +
  'fact facts didyouknow curious interesting science history explained meme memes funny comedy lol lmao humor ' +
  'ai tool tools app apps crypto cryptocurrency coin coins market trading trader money price chart ' +
  'animal animals cute pet pets genz gen people guy guys man woman men women thing stuff video everyone someone').split(' '));
const STOP = new Set(('a an the and or but if so of to in on at for with from by as is are was were be been being am i im me my mine we us our ' +
  'you your yours u ur he him his she her it its they them their this that these those what whats when where who whom why how which ' +
  'just not no yes yeah do does did done doing have has had having will would can could should may might must shall get gets got getting ' +
  'go goes going gone gonna wanna gotta like likes really very too also all any some more most less than then there here out up down off ' +
  'over under about into onto only one two three new now day days time times watch watching wait end till until see seen look looks ' +
  'lets let s t don dont can cant it’s isn isnt aren arent wasn wasnt won wont didn didnt doesn doesnt im ive id youre via pov ' +
  'last again first still ever never every much many way ways back even well good bad best better big little lot lots make makes made ' +
  'know knew think thought say says said tell told want need take took come came give gave find found use used try trying work works ' +
  'right left next before after while during because since though although why whats who’s here’s that’s there’s let’s don’t can’t ' +
  'i’m you’re it’s didn’t doesn’t won’t isn’t omg wow pls please bro bruh guys literally actually basically honestly ok okay yall ' +
  'something nothing anything everything always sometimes maybe probably finally already almost enough each other another such own same ' +
  'year years week weeks month months hour hours minute minutes second seconds old young real true sure free full ever per vs x').split(' '));
// Everyday words: allowed, but they make weak coins.
const COMMON = new Set(('need needed become became deserve appreciate whatever around behind below above across along among ' +
  'start starts started stop stopped keep kept call called feel feels felt seem seems help helps helpful love loved hate hated ' +
  'happen happens happened show shows showed move moved turn turned leave left bring brought begin began believe change changed ' +
  'play played run running walk talk talked open opening close live lived stay stayed meet hear heard read hold held stand understand ' +
  'pay paid buy sell sold spend lose lost win won fall falling fell rise rising grow cut send sent build built wish wished ' +
  'crazy insane wild epic amazing awesome cool nice great huge tiny small large high low long short fast slow hard easy ' +
  'different important possible whole entire certain simple quick strange weird scary creepy sad happy angry ' +
  'everyone someone anyone nobody somebody everybody people person life world home house place school work job game games ' +
  'way part point side case fact group number problem question idea story stories word words name names night morning ' +
  'today yesterday tomorrow week season episode moment').split(' '));
// Well-known names with a ticker people already use.
const KNOWN = { bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL', dogecoin: 'DOGE', doge: 'DOGE',
  chatgpt: 'GPT', gpt: 'GPT', openai: 'OPENAI', artificialintelligence: 'AI', spiderman: 'SPIDEY', capybara: 'CAPY', elon: 'ELON', musk: 'ELON',
  donald: 'TRUMP', trump: 'TRUMP', nasa: 'NASA', pepe: 'PEPE', grinch: 'GRINCH', roblox: 'ROBLOX', skibidi: 'SKIBIDI', satoshi: 'SATOSHI' };
const NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', DOGE: 'Dogecoin', GPT: 'ChatGPT', OPENAI: 'OpenAI', SPIDEY: 'Spider-Man', CAPY: 'Capybara' };
const VERB = new Set('is are was were may might will would has have had says said can could should must just gets getting got went goes keeps'.split(' '));
// Leading words that frame a caption rather than say what it is about.
const LEAD = /^(?:(?:pov|breaking down|breaking news|breaking(?=\s*[:!|-])|just in|now(?=\s*[:!|-])|update(?=\s*[:!|-])|omg|wow|wait for it|watch|this is|here'?s|here is|what (?:is|are|was|were|if|happens)|why (?:do|does|is|are)|how (?:to|do|does|is|are)|when (?:you|your|ur)|did you know(?: that)?|fun fact|creepy fact|true fact|curious fact|me when|tell me|i just|you won'?t believe)\b[\s:,!.-]*)+/i;

const strip = s => s.replace(/#[\p{L}\p{N}_]+|@\S+|https?:\S+/gu, ' ');
const clean = s => s.normalize('NFKD').replace(/[^a-z0-9]/gi, '').toUpperCase();
const tick = w => KNOWN[w.toLowerCase()] || clean(w);
const title = s => s.split(' ').filter(Boolean).map(w => /^[A-Z0-9$]{2,5}$/.test(w) && !/^[A-Z]{4,}$/.test(w) ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
const singular = w => w.length > 4 && /[^s]s$/i.test(w) && !/(ss|us|is)$/i.test(w) ? w.slice(0, -1) : w;

function tokens(text) {
  const out = []; let start = true;
  for (const m of text.matchAll(/\$?[\p{L}\p{N}]+(?:['’][\p{L}]+)?|[.!?:;|\n]+/gu)) {
    const raw = m[0];
    if (/^[.!?:;|\n]+$/.test(raw)) { start = true; out.push(null); continue; }
    const low = raw.toLowerCase().replace(/^\$/, '').replace(/’/g, "'");
    out.push({ raw, low: /'/.test(low) ? low.replace(/'/g, '') + "'" : low, start }); start = false;
  }
  return out;
}

export function suggest(caption = '', author = '', { topic = '', comments = [] } = {}) {
  const tags = [...caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1].toLowerCase())
    .filter(t => !FILLER.has(t) && !/^(fy|viral|foryou|xyz)/.test(t));
  const shouting = (strip(caption).match(/\p{Lu}/gu) || []).length > 0.6 * (strip(caption).match(/\p{L}/gu) || []).length;
  const toks = tokens(strip(caption));
  // Title Case captions capitalise every word, so capitals say nothing there
  const ws = toks.filter(Boolean), caps = ws.filter(t => /^\p{Lu}/u.test(t.raw)).length;
  const capsMean = !shouting && !(ws.length >= 4 && caps > 0.6 * ws.length);
  const said = ' ' + comments.slice(0, 15).map(c => c.t || c).join(' ').toLowerCase() + ' ';
  const tagText = tags.join(' ');

  // score each content word
  const score = new Map();
  const content = t => t && t.low.length > 1 && !t.low.endsWith("'") && !STOP.has(t.low) && !FILLER.has(t.low) && !/^\d+$/.test(t.low);
  toks.forEach((t, i) => {
    if (!content(t)) return;
    let s = 1;
    if (t.raw.startsWith('$') && /[a-z]/i.test(t.raw)) s += 6;                    // $cashtag
    if (KNOWN[t.low]) s += 4;
    if (capsMean && /^\p{Lu}/u.test(t.raw) && !t.start) s += 2.5;                 // a name mid-sentence
    if (capsMean && /^[\p{Lu}\p{N}]{2,6}$/u.test(t.raw) && /\p{Lu}/u.test(t.raw)) s += 2;
    if (COMMON.has(t.low) || COMMON.has(singular(t.low))) s -= 1.5;                  // an acronym: NASA, SNL
    if (tagText.includes(t.low) || tags.some(g => t.low.includes(g) && g.length > 3)) s += 2;
    const heard = said.split(t.low).length - 1; s += Math.min(3, heard);         // comments keep saying it
    if (t.low.length >= 5) s += 0.5;
    if (GENERIC.has(t.low) || GENERIC.has(singular(t.low))) s -= 2.5;
    if (t.low.length > 10) s -= 1;
    if (i < 8) s += 0.3;                                                         // the caption opens with it
    score.set(t.low, Math.max(score.get(t.low) || -9, s));
  });

  // candidates: single words, neighbouring pairs, specific hashtags
  const cand = [];
  const add = (tk, label, s) => { if (tk && tk.length >= 2 && tk.length <= 10) cand.push({ tk, label, s }); };
  for (const [w, s] of score) add(tick(w), w, s);
  toks.forEach((a, i) => {
    const b = toks[i + 1];
    if (!content(a) || !content(b) || KNOWN[a.low] || KNOWN[b.low]) return;
    const sa = score.get(a.low), sb = score.get(b.low);
    const backed = tagText.includes(a.low + b.low);                              // #huntereyes backs "hunter eyes"
    if (!backed && (sa < 2.5 || sb < 2.5)) return;                               // only pairs of strong words
    const bonus = backed ? 3 : 0;
    add(clean(a.low + b.low), `${a.raw} ${b.raw}`, (sa + sb) * 0.75 + bonus);
  });
  tags.forEach(t => { if (!GENERIC.has(t)) add(tick(t), t, 1.5 + (score.get(t) || 0) + Math.min(2, said.split(t).length - 1)); });

  const best = new Map();
  cand.sort((a, b) => b.s - a.s).forEach(c => { if (!best.has(c.tk)) best.set(c.tk, c); });
  let ranked = [...best.values()];
  // drop a single word whose phrase already won, unless it scores on its own (keep variety)
  const tickers = [];
  for (const c of ranked) {
    if (tickers.length >= 4) break;
    if (tickers.some(t => t.length > c.tk.length && t.includes(c.tk)) && c.s < 4) continue;
    tickers.push(c.tk);
  }
  if (!tickers.length) tickers.push(clean(author).slice(0, 10) || 'CLIP');

  // name: the caption's own words, minus framing ("POV:", "What are…") and hype; cut at a natural break
  const clauses = strip(caption).replace(/\p{Extended_Pictographic}+/gu, '\n').split(/[\n.!?|‼:;,()"“”]|\s[-–—]\s/)
    .map(x => x.replace(/[^\p{L}\p{N}'’$& -]/gu, ' ').replace(/\s+/g, ' ').trim()).filter(x => /\p{L}{2}/u.test(x));
  const hasContent = x => tokens(x).some(t => content(t) && !GENERIC.has(t.low));
  let cut = false, popped = false;
  const tidy = x => {
    if (x.length <= 32) return x;
    cut = true; x = x.slice(0, 33).replace(/\s+\S*$/, '');
    const w = x.split(' '); while (w.length > 1 && STOP.has(w[w.length - 1].toLowerCase().replace(/[’']/g, ''))) { w.pop(); popped = true; }
    return w.join(' ');
  };
  let name = '';
  for (const c of clauses.slice(0, 3)) {
    const lead = c.replace(LEAD, '').trim();
    const pick = lead && hasContent(lead) ? lead : c;
    if (hasContent(pick) || pick.split(' ').length >= 3) { name = tidy(pick); break; }
  }
  // a long caption cut short: a strong name or phrase from it reads better ("Breaking down the last 24" -> "Trump")
  if (cut) {
    // keep the subject: the words before the first verb ("World War III may have…" -> "World War III")
    const w = name.split(' '), v = w.findIndex((x, i) => i > 0 && VERB.has(x.toLowerCase()));
    const top0 = ranked[0];
    if (v >= 1 && tokens(w.slice(0, v).join(' ')).some(t => content(t))) name = w.slice(0, v).join(' ');
    else if (!popped && top0 && top0.s >= 5 && !name.toLowerCase().includes(top0.label.toLowerCase())) name = NAMES[top0.tk] || title(top0.label.replace(/^\$/, ''));
  }
  if (name && (shouting || name === name.toUpperCase() || capsMean === false && name.split(' ').length > 1 && caps > 0.6 * ws.length && shouting)) name = title(name.toLowerCase());
  const top = ranked[0];
  if (!name || name.split(' ').length > 6) name = top ? NAMES[top.tk] || title(top.label.replace(/^\$/, '')) : '';
  if (name.length < 3) name = tags.filter(t => !GENERIC.has(t)).slice(0, 2).map(t => t[0].toUpperCase() + t.slice(1)).join(' ') || (author ? `${author} clip` : 'Clip coin');
  name = name.trim(); name = name[0].toUpperCase() + name.slice(1);
  return { name, tickers };
}
