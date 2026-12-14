// End-to-end check of pump.fun on devnet with the admin key: create a coin + first buy, buy more, sell half.
const { Connection, Keypair, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } = require('@solana/spl-token');
const BN = require('bn.js');
const fs = require('fs');
const P = require('@pump-fun/pump-sdk');

(async () => {
  const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
  const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync('.keys/admin.json', 'utf8'))));
  const online = new P.OnlinePumpSdk(conn);
  const send = (ixs, extra = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [me, ...extra], { commitment: 'confirmed' });
  const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()]);

  const mint = Keypair.generate();
  const sol = new BN(0.02 * LAMPORTS_PER_SOL);
  const ixs = await P.PUMP_SDK.createV2AndBuyInstructions({ global, mint: mint.publicKey, name: 'Clipcoin test', symbol: 'TEST',
    uri: process.argv[2] || 'https://devnet.irys.xyz/DCgGEiCXfWEEDt9fNJhsPEaSZoiitJBm2fZom6XnYG4W',
    creator: me.publicKey, user: me.publicKey, solAmount: sol, mayhemMode: false,
    amount: P.getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: sol }) });
  console.log('create+buy', await send(ixs, [mint]), 'mint', mint.publicKey.toBase58());

  const buy = await online.fetchBuyState(mint.publicKey, me.publicKey, TOKEN_2022_PROGRAM_ID);
  const q = new BN(0.01 * LAMPORTS_PER_SOL);
  const bIx = await P.PUMP_SDK.buyExactQuoteInV3Instructions({ bondingCurve: buy.bondingCurve, associatedUserAccountInfo: buy.associatedUserAccountInfo,
    mint: mint.publicKey, user: me.publicKey, quoteAmount: q, slippage: 1, tokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: buy.quoteTokenProgram,
    amount: P.getBuyV3TokenAmountFromQuoteAmount({ global, feeConfig, mintSupply: buy.bondingCurve.tokenTotalSupply, bondingCurve: buy.bondingCurve, amount: q, curveBaseTokenBalance: buy.curveBaseTokenBalance }) });
  console.log('buy', await send(bIx));

  const ata = getAssociatedTokenAddressSync(mint.publicKey, me.publicKey, false, TOKEN_2022_PROGRAM_ID);
  const bal = new BN((await conn.getTokenAccountBalance(ata)).value.amount);
  const half = bal.divn(2);
  const sell = await online.fetchSellState(mint.publicKey, me.publicKey, TOKEN_2022_PROGRAM_ID);
  const out = P.getSellSolAmountFromTokenAmount({ global, feeConfig, mintSupply: sell.bondingCurve.tokenTotalSupply, bondingCurve: sell.bondingCurve, amount: half });
  const sIx = await P.PUMP_SDK.sellV3Instructions({ bondingCurve: sell.bondingCurve, mint: mint.publicKey, user: me.publicKey, amount: half,
    quoteAmount: out, slippage: 1, tokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: sell.quoteTokenProgram });
  console.log('sell', out.toString(), await send(sIx));

  const bc = await online.fetchBondingCurve(mint.publicKey);
  const mc = P.bondingCurveMarketCap({ mintSupply: bc.tokenTotalSupply, virtualQuoteReserves: bc.virtualQuoteReserves, virtualTokenReserves: bc.virtualTokenReserves });
  console.log('market cap SOL', Number(mc) / 1e9, 'realQuote', Number(bc.realQuoteReserves) / 1e9, 'complete', bc.complete);
})().catch(e => { console.error('ERR', e.message, e.logs?.slice(-6)); process.exit(1); });
