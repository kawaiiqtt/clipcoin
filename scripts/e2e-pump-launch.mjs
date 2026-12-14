// Full launch path the site uses, run with the admin key: upload tagged metadata to Irys devnet,
// create the pump.fun coin with that URI, then find it again through Irys GraphQL and verify on-chain.
import { Uploader } from '@irys/upload';
import { Solana } from '@irys/upload-solana';
import { Connection, Keypair, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, getTokenMetadata } from '@solana/spl-token';
import BN from 'bn.js';
import bs58 from 'bs58';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const P = createRequire(import.meta.url)('@pump-fun/pump-sdk');

const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync('.keys/admin.json', 'utf8'))));
const irys = await Uploader(Solana).withWallet(bs58.encode(me.secretKey)).withRpc('https://api.devnet.solana.com').devnet();
const mint = Keypair.generate(), vid = '7000000000000000' + String(Date.now()).slice(-3);
const meta = JSON.stringify({ name: 'Clipcoin test', symbol: 'TEST', description: 'test', image: '', showName: true, createdOn: 'Clipcoin',
  video: `https://www.tiktok.com/@test/video/${vid}` });
const price = await irys.getPrice(Buffer.byteLength(meta)); const bal = await irys.getLoadedBalance();
if (bal.lt(price)) await irys.fund(price.minus(bal).multipliedBy(2).integerValue());
const up = await irys.upload(meta, { tags: [{ name: 'Content-Type', value: 'application/json' }, { name: 'App-Name', value: 'clipcoin-devnet' },
  { name: 'Video-Id', value: vid }, { name: 'Mint', value: mint.publicKey.toBase58() }] });
const uri = `https://devnet.irys.xyz/${up.id}`; console.log('metadata', uri);

const [global, feeConfig] = await Promise.all([new P.OnlinePumpSdk(conn).fetchGlobal(), new P.OnlinePumpSdk(conn).fetchFeeConfig()]);
const sol = new BN(0.01 * LAMPORTS_PER_SOL);
const ixs = await P.PUMP_SDK.createV2AndBuyInstructions({ global, mint: mint.publicKey, name: 'Clipcoin test', symbol: 'TEST', uri,
  creator: me.publicKey, user: me.publicKey, solAmount: sol, mayhemMode: false,
  amount: P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: sol }) });
console.log('create', await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [me, mint], { commitment: 'confirmed' }));

const q = `{ transactions(tags: [{ name: "App-Name", values: ["clipcoin-devnet"] }], first: 20, order: DESC) { edges { node { id tags { name value } } } } }`;
const g = await (await fetch('https://devnet.irys.xyz/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })).json();
const found = g.data.transactions.edges.map(e => e.node).find(n => n.id === up.id);
console.log('found in index:', !!found, found?.tags.map(t => t.name + '=' + t.value).join(' '));
const md = await getTokenMetadata(conn, mint.publicKey, 'confirmed', TOKEN_2022_PROGRAM_ID);
console.log('on-chain uri matches:', md?.uri === uri, '| name', md?.name);
