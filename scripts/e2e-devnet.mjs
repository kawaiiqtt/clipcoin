// End-to-end check on devnet with the admin key: launch a clip token, buy, sell, and find it again by video id.
import { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from '@solana/web3.js';
import BN from 'bn.js';
import { readFile } from 'node:fs/promises';
import { DynamicBondingCurveClient, getCurrentPoint, getPriceFromSqrtPrice, METAPLEX_PROGRAM_ID } from '@meteora-ag/dynamic-bonding-curve-sdk';

const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
const dbc = new DynamicBondingCurveClient(conn, 'confirmed');
const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile('.keys/admin.json', 'utf8'))));
const CONFIG = new PublicKey(JSON.parse(await readFile('src/config.json', 'utf8')).config);
const vid = process.argv[2] || '7000000000000000' + String(Date.now()).slice(-3);
const send = (tx, extra = []) => sendAndConfirmTransaction(conn, tx, [me, ...extra], { commitment: 'confirmed' });

const mint = Keypair.generate();
const launch = await dbc.creator.createPoolWithFirstBuy({
  createPoolParam: { name: 'Clip ' + vid, symbol: 'TEST', uri: `https://www.tiktok.com/@test/video/${vid}`,
    payer: me.publicKey, poolCreator: me.publicKey, config: CONFIG, baseMint: mint.publicKey },
  firstBuyParam: { buyer: me.publicKey, buyAmount: new BN(0.05 * LAMPORTS_PER_SOL), minimumAmountOut: new BN(1), referralTokenAccount: null } });
console.log('launch', await send(launch, [mint]));

const pool = await dbc.state.getPoolByBaseMint(mint.publicKey);
const cfg = await dbc.state.getPoolConfig(CONFIG);
console.log('pool', pool.publicKey.toBase58(), 'price', getPriceFromSqrtPrice(pool.account.poolState.sqrtPrice, 6, 9).toString(), 'quoteReserve', pool.account.poolState.quoteReserve.toString());

for (const sell of [false, true]) {
  const fresh = await dbc.state.getPool(pool.publicKey);
  const bal = sell ? new BN((await conn.getParsedTokenAccountsByOwner(me.publicKey, { mint: mint.publicKey })).value[0].account.data.parsed.info.tokenAmount.amount).divn(2) : new BN(0.02 * LAMPORTS_PER_SOL);
  const q = dbc.pool.swapQuote({ virtualPool: fresh, config: cfg, swapBaseForQuote: sell, amountIn: bal, slippageBps: 100, hasReferral: false,
    currentPoint: await getCurrentPoint(conn, cfg.activationType) });
  const tx = await dbc.pool.swap({ owner: me.publicKey, pool: pool.publicKey, amountIn: bal, minimumAmountOut: q.minimumAmountOut, swapBaseForQuote: sell, referralTokenAccount: null });
  console.log(sell ? 'sell' : 'buy', q.outputAmount.toString(), await send(tx));
}

const list = await dbc.state.getPoolsByConfig(CONFIG);
const md = PublicKey.findProgramAddressSync([Buffer.from('metadata'), METAPLEX_PROGRAM_ID.toBuffer(), mint.publicKey.toBuffer()], METAPLEX_PROGRAM_ID)[0];
const d = (await conn.getAccountInfo(md)).data; const n = d.readUInt32LE(65);
console.log('pools in config', list.length, '| metadata name:', JSON.stringify(d.slice(69, 69 + n).toString().replace(/\0/g, '')));
