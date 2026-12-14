// Suggests coin names and tickers from what a clip is about: its specific hashtags and key caption words,
// skipping filler (fyp, viral, …) and common words. Shared by the app and its test.
const FILLER = new Set(('fyp fy fypage fypシ fypシ゚viral foryou foryoupage foryourpage viral viralvideo viralvideos goviral trending trend tiktok ' +
  'blowthisup xyzbca zyxcba explore explorepage capcut duet stitch reels repost original video videos funny funnyvideos meme memes memesdaily ' +
  'comedy lol lmao fun relatable relateable parati paratii comment comments edit edits pfy foruyou blowup fyppp fypp foryoupage❤️❤️ giftok greenscreen').split(' '));
const STOP = new Set(('a an the and or but if so of to in on at for with from by as is are was were be been being am i im i\'m me my we our you your ' +
  'he she it its they them this that these those what when where who why how just not no yes do does did done have has had will would can could ' +
  'should get got go going gonna like really very too also all any some more most than then there here out up down off over about into only ' +
  'one two new now today day time watch wait end till until see look lets let\'s s t don\'t dont can\'t cant it\'s via part pov when last again first still ever never every much many thing things way').split(' '));
const KNOWN = { bitcoin: 'BTC', ethereum: 'ETH', solana: 'SOL', chatgpt: 'GPT', openai: 'OPENAI', artificialintelligence: 'AI', dogecoin: 'DOGE' };

function words(caption) {
  const tags = [...caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1].toLowerCase()).filter(t => !FILLER.has(t) && !/^fy|viral|foryou/.test(t));
  const text = caption.replace(/#[\p{L}\p{N}_]+|@\S+|https?:\S+/gu, ' ');
  const ws = [...text.matchAll(/[\p{L}\p{N}$]+(?:'[\p{L}]+)?/gu)].map(m => m[0])
    .filter(w => w.length > 1 && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w));
  return { tags, ws };
}
const clean = s => s.normalize('NFKD').replace(/[^a-z0-9]/gi, '').toUpperCase();
const ticker = s => KNOWN[s.toLowerCase()] || clean(s);

export function suggest(caption = '', author = '') {
  const { tags, ws } = words(caption);
  const out = [];
  const fits = t => t && t.length >= 2 && t.length <= 10;
  const add = t => { if (fits(t) && !out.includes(t)) out.push(t); };
  const key = ws.filter(w => w.length > 2);
  // well-known coins and tools first (bitcoin -> BTC, chatgpt -> GPT)
  [...key, ...tags].forEach(w => { const k = KNOWN[w.toLowerCase()]; if (k) add(k); });
  if (key.length >= 2) add(ticker(key[0]) + ticker(key[1]));   // two key words, e.g. HUNTEREYES
  if (key[0]) add(ticker(key[0]));                              // the key word
  tags.forEach(t => add(ticker(t)));                            // specific hashtags
  if (key.length >= 3) add(key.slice(0, 4).map(w => clean(w)[0] || '').join('')); // acronym
  if (!out.length) { const t = ticker(key[0] || tags[0] || author || 'CLIP'); out.push(t.slice(0, 10) || 'CLIP'); }
  // name: the caption's opening words (no hashtags/emoji), cut at a word boundary
  const plain = caption.replace(/#[\p{L}\p{N}_]+|@\S+|https?:\S+/gu, ' ').replace(/[^\p{L}\p{N}'?!.,$ -]/gu, ' ').replace(/\s+/g, ' ').trim();
  let name = plain.split(/[.?!]/)[0].trim();
  if (name.length > 32) name = name.slice(0, 33).replace(/\s+\S*$/, '');
  if (name.length < 3) name = tags.slice(0, 2).map(t => t[0].toUpperCase() + t.slice(1)).join(' ') || 'Clip coin';
  return { name, tickers: out.slice(0, 4) };
}
