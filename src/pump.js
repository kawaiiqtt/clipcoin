// pump.fun on Solana mainnet: launch (Irys metadata + create_v2 + first buy), discovery, quotes and trades.
import { PublicKey, Transaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, getTokenMetadata } from '@solana/spl-token';
import BN from 'bn.js';
import bs58 from 'bs58';
import {
  OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount, getBuyV3TokenAmountFromQuoteAmount,
  getSellSolAmountFromTokenAmount, bondingCurvePda,
} from '@pump-fun/pump-sdk';
import { WebUploader } from '@irys/web-upload';
import { WebSolana } from '@irys/web-upload-solana';

export const APP_TAG = 'clipcoin';
const IRYS = 'https://uploader.irys.xyz';     // Irys mainnet: uploads and the search (GraphQL) API
const GATEWAY = 'https://gateway.irys.xyz';   // where uploaded images and coin details are read from (permanent)
// pump.fun does not follow the gateway's redirect, so coins point straight at the file's final address on Irys's CDN.
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function direct(id) {
  let bits = '', out = '';
  for (const b of bs58.decode(id)) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return `https://${out}.mainnet-1.datasprite-cdn.com/${id}/`;
}
const SLIPPAGE = 10;                          // percent; busy mainnet coins move fast
const TOKEN_DEC = 6;

let online, globalState, feeConfig;
export function initPump(conn) { online = new OnlinePumpSdk(conn); }
async function params() {
  if (!globalState) [globalState, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()]);
  return { global: globalState, feeConfig };
}

/* ---------- Irys (metadata + image storage, paid by the launcher's wallet in SOL) ---------- */
async function irysFor(wallet, walletPk, rpc) {
  const adapter = {
    publicKey: walletPk,
    signMessage: async m => { const r = await wallet.signMessage(m, 'utf8'); return r?.signature ?? r; },
    signTransaction: tx => wallet.signTransaction(tx),
    signAllTransactions: txs => wallet.signAllTransactions(txs),
    sendTransaction: async (tx, connection, opts) => {
      tx.feePayer = walletPk;
      if (!tx.recentBlockhash) tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;
      const signed = await wallet.signTransaction(tx);
      return connection.sendRawTransaction(signed.serialize(), opts);
    },
  };
  return WebUploader(WebSolana).withProvider(adapter).withRpc(rpc);
}

/* ---------- discovery: every Clipcoin launch is tagged on Irys, then checked on-chain ---------- */
const verified = new Map(); // mint -> { ok, name, symbol, uri }
// Coins kept off the site (test launches). They still exist on pump.fun; this only hides them here.
const HIDDEN = new Set(['5skUZxgg9CaoyudSgT8NGG9Vvp4LMaBvpFVxaUYFuQoY', '59JgAbDtibaEgZNRTdVmZi24CVtqp7BjpELbXXNrbDEj', '8VeB8Lo6KzS5KdYF6pxEiXEM6qB6ZeK63U8AqeNQeCuf']);
export async function loadPumpCoins(conn) {
  const query = `{ transactions(tags: [{ name: "App-Name", values: ["${APP_TAG}"] }], first: 100, order: DESC) { edges { node { id tags { name value } } } } }`;
  const r = await fetch(`${IRYS}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
  const nodes = (await r.json()).data?.transactions?.edges?.map(e => e.node) || [];
  const cands = nodes.map(n => {
    const t = Object.fromEntries(n.tags.map(x => [x.name, x.value]));
    return { metaId: n.id, vid: t['Video-Id'], mint: t.Mint };
  }).filter(c => c.vid && c.mint && !HIDDEN.has(c.mint) && /^\d{8,}$/.test(c.vid));
  // Verify: the mint's on-chain metadata must point at this upload (stops anyone tagging a coin that isn't theirs).
  await Promise.all(cands.filter(c => !verified.has(c.mint)).map(async c => {
    try {
      const md = await getTokenMetadata(conn, new PublicKey(c.mint), 'confirmed', TOKEN_2022_PROGRAM_ID);
      verified.set(c.mint, { ok: md?.uri === direct(c.metaId) || md?.uri === `${GATEWAY}/${c.metaId}`, name: md?.name, symbol: md?.symbol, uri: md?.uri });
    } catch { /* coin not created (yet); check again next time */ }
  }));
  const good = cands.filter(c => verified.get(c.mint)?.ok);
  if (!good.length) return [];
  const { global } = await params();
  const infos = await conn.getMultipleAccountsInfo(good.map(c => bondingCurvePda(new PublicKey(c.mint))));
  return good.map((c, i) => {
    if (!infos[i]) return null;
    const bc = PUMP_SDK.decodeBondingCurve(infos[i]);
    const price = Number(bc.virtualQuoteReserves) / Number(bc.virtualTokenReserves); // lamports per base unit
    const mcap = price * Number(bc.tokenTotalSupply) / LAMPORTS_PER_SOL;
    const progress = bc.complete ? 1 : Math.max(0, 1 - Number(bc.realTokenReserves) / Number(global.initialRealTokenReserves));
    const v = verified.get(c.mint);
    return { kind: 'pump', vid: c.vid, mint: new PublicKey(c.mint), baseMint: new PublicKey(c.mint), metaUri: v.uri,
      name: v.name, symbol: v.symbol, mcap, progress, raised: Number(bc.realQuoteReserves) / LAMPORTS_PER_SOL, complete: bc.complete,
      address: bondingCurvePda(new PublicKey(c.mint)) };
  }).filter(Boolean);
}

/* ---------- launch ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Irys sometimes can't see a just-sent top-up yet ("failed to post funding tx - <id>"): the SOL is already sent, so keep re-submitting that id.
async function fundIrys(irys, amount, onStep) {
  try { return await irys.fund(amount); } catch (e) {
    const id = String(e?.message || e).match(/funding tx - (\w+)/)?.[1]; if (!id) throw e;
    for (let i = 0; i < 12; i++) {
      onStep('Storage top-up sent, waiting for it to confirm…'); await sleep(5000);
      try { return await irys.funder.submitFundTransaction(id); } catch {}
    }
    throw new Error(`Storage top-up ${id} was sent but not credited yet. Wait a minute and press Launch again; it will be used then.`);
  }
}
export async function launchPump({ conn, rpc, wallet, walletPk, video, form, image, onStep, sendTx, Keypair }) {
  const mint = Keypair.generate();
  onStep('Preparing upload…');
  const irys = await irysFor(wallet, walletPk, rpc);
  const imgBytes = Buffer.from(await image.arrayBuffer());
  const draft = JSON.stringify({ name: form.name, symbol: form.symbol, description: form.description, image: direct('1'.repeat(44)).replace(/./g, 'x') + 'xx',
    showName: true, createdOn: 'Clipcoin', twitter: form.twitter || undefined, telegram: form.telegram || undefined, website: form.website || video.url, video: video.url });
  const need = (await irys.getPrice(imgBytes.length)).plus(await irys.getPrice(Buffer.byteLength(draft) + 64));
  const have = await irys.getBalance();
  // Top up enough for ~50 launches at once (about 0.0005 SOL), so later launches skip this slow step entirely.
  if (have.lt(need)) { onStep('One-time storage top-up (about 0.0005 SOL): approve it, then wait ~30 s for it to confirm…');
    await fundIrys(irys, need.constructor.max(need.multipliedBy(50), 500000).integerValue(), onStep);
    // the storage node credits the top-up a little after it confirms: wait for it, or the uploads are refused
    for (let i = 0; i < 20 && (await irys.getBalance()).lt(need); i++) { onStep('Waiting for the storage top-up to arrive…'); await sleep(3000); } }
  onStep('Sign to upload the image…');
  const img = await irys.upload(imgBytes, { tags: [{ name: 'Content-Type', value: image.type || 'image/png' }, { name: 'App-Name', value: `${APP_TAG}-image` }] });
  const meta = JSON.stringify({ ...JSON.parse(draft), image: direct(img.id) });
  onStep('Sign to upload the coin details…');
  const up = await irys.upload(meta, { tags: [{ name: 'Content-Type', value: 'application/json' }, { name: 'App-Name', value: APP_TAG },
    { name: 'Video-Id', value: video.id }, { name: 'Mint', value: mint.publicKey.toBase58() }] });
  onStep('Approve the launch on pump.fun…');
  const { global, feeConfig } = await params();
  const sol = new BN(Math.round(form.buy * LAMPORTS_PER_SOL));
  const ixs = await PUMP_SDK.createV2AndBuyInstructions({ global, mint: mint.publicKey, name: form.name, symbol: form.symbol,
    uri: direct(up.id), creator: walletPk, user: walletPk, solAmount: sol, mayhemMode: false,
    amount: getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: sol }) });
  // A long name plus the storage link can push create+buy past Solana's 1232-byte limit: then create the coin first,
  // and make the first buy right after it in a second, separate approval.
  const one = new Transaction().add(...ixs); one.feePayer = walletPk; one.recentBlockhash = PublicKey.default.toBase58();
  let sig;
  if (one.serializeMessage().length + 1 + 64 * 2 <= 1232) sig = await sendTx(new Transaction().add(...ixs), [mint]);
  else {
    sig = await sendTx(new Transaction().add(ixs[0]), [mint]);
    onStep('Coin created. Approve your first buy…');
    sig = await sendTx(new Transaction().add(...ixs.slice(1)));
  }
  return { sig, mint: mint.publicKey };
}

/* ---------- trading ---------- */
export async function pumpQuote(mint, user, side, amount) {
  const { global, feeConfig } = await params();
  if (side === 'b') {
    const s = await online.fetchBuyState(mint, user, TOKEN_2022_PROGRAM_ID);
    const q = new BN(Math.round(amount * LAMPORTS_PER_SOL));
    const out = getBuyV3TokenAmountFromQuoteAmount({ global, feeConfig, mintSupply: s.bondingCurve.tokenTotalSupply, bondingCurve: s.bondingCurve,
      amount: q, curveBaseTokenBalance: s.curveBaseTokenBalance });
    return { state: s, inAmount: q, outAmount: out, out: Number(out) / 10 ** TOKEN_DEC };
  }
  const s = await online.fetchSellState(mint, user, TOKEN_2022_PROGRAM_ID);
  const t = new BN(Math.round(amount * 10 ** TOKEN_DEC));
  const out = getSellSolAmountFromTokenAmount({ global, feeConfig, mintSupply: s.bondingCurve.tokenTotalSupply, bondingCurve: s.bondingCurve, amount: t });
  return { state: s, inAmount: t, outAmount: out, out: Number(out) / LAMPORTS_PER_SOL };
}
export async function pumpTradeTx(mint, user, side, amount) {
  const q = await pumpQuote(mint, user, side, amount), s = q.state;
  const ixs = side === 'b'
    ? await PUMP_SDK.buyExactQuoteInV3Instructions({ bondingCurve: s.bondingCurve, associatedUserAccountInfo: s.associatedUserAccountInfo, mint, user,
        quoteAmount: q.inAmount, amount: q.outAmount, slippage: SLIPPAGE, tokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: s.quoteTokenProgram })
    : await PUMP_SDK.sellV3Instructions({ bondingCurve: s.bondingCurve, mint, user, amount: q.inAmount, quoteAmount: q.outAmount, slippage: SLIPPAGE,
        tokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: s.quoteTokenProgram });
  return new Transaction().add(...ixs);
}

/* ---------- default coin image: a card drawn from the clip's caption, used when no photo is chosen ---------- */
export function defaultImage(title, author) {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 512, 512); g.addColorStop(0, '#25f4ee'); g.addColorStop(1, '#fe2c55');
  x.fillStyle = g; x.fillRect(0, 0, 512, 512);
  x.fillStyle = '#000'; x.font = 'bold 54px system-ui, sans-serif'; x.textBaseline = 'top';
  const words = (title || 'Clip').split(/\s+/); let line = '', y = 60;
  for (const w of words) { if (x.measureText(line + w).width > 420) { x.fillText(line, 46, y); y += 64; line = ''; if (y > 340) break; } line += w + ' '; }
  if (y <= 340) x.fillText(line, 46, y);
  x.font = '600 30px system-ui, sans-serif'; x.fillText('@' + (author || 'tiktok'), 46, 430);
  return new Promise(res => c.toBlob(res, 'image/png'));
}
