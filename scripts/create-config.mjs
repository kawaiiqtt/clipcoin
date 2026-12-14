// One-time setup: creates the Clipcoin bonding-curve config on Solana devnet.
// Every clip token launched from the site uses this config.
import { Connection, Keypair, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { readFile, writeFile } from 'node:fs/promises';
import {
  DynamicBondingCurveClient, buildCurveWithMarketCap, TokenType, TokenDecimal, TokenAuthorityOption,
  BaseFeeMode, CollectFeeMode, MigrationOption, MigrationFeeOption, ActivationType,
} from '@meteora-ag/dynamic-bonding-curve-sdk';

const RPC = process.env.RPC || 'https://api.devnet.solana.com';
const conn = new Connection(RPC, 'confirmed');
const load = async f => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(f, 'utf8'))));
const save = (f, k) => writeFile(f, JSON.stringify(Array.from(k.secretKey)));

const admin = await load('.keys/admin.json').catch(async () => { const k = Keypair.generate(); await save('.keys/admin.json', k); return k; });
console.log('admin', admin.publicKey.toBase58());
if (await conn.getBalance(admin.publicKey) < 0.2 * LAMPORTS_PER_SOL) {
  const sig = await conn.requestAirdrop(admin.publicKey, 1 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, 'confirmed');
}
console.log('balance', (await conn.getBalance(admin.publicKey)) / LAMPORTS_PER_SOL, 'SOL');

const curve = buildCurveWithMarketCap({
  token: { tokenType: TokenType.SPLToken, tokenBaseDecimal: TokenDecimal.SIX, tokenQuoteDecimal: TokenDecimal.NINE,
    tokenAuthorityOption: TokenAuthorityOption.Immutable, totalTokenSupply: 1_000_000_000, leftover: 0 },
  fee: { baseFeeParams: { baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
      feeSchedulerParam: { startingFeeBps: 100, endingFeeBps: 100, numberOfPeriod: 0, totalDuration: 0 } },
    dynamicFeeEnabled: false, collectFeeMode: CollectFeeMode.QuoteToken,
    creatorTradingFeePercentage: 50, poolCreationFee: 0, enableFirstSwapWithMinFee: false },
  migration: { migrationOption: MigrationOption.MET_DAMM_V2, migrationFeeOption: MigrationFeeOption.FixedBps100,
    migrationFee: { feePercentage: 0, creatorFeePercentage: 0 } },
  liquidityDistribution: { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: 50,
    creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: 50 },
  lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0,
    totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
  activationType: ActivationType.Slot,
  initialMarketCap: 3,      // in SOL: market cap of a brand-new clip token
  migrationMarketCap: 40,   // in SOL: where the curve completes (~8 SOL raised)
});

const client = new DynamicBondingCurveClient(conn, 'confirmed');
const config = Keypair.generate();
const tx = await client.partner.createConfig({ ...curve, config: config.publicKey, feeClaimer: admin.publicKey,
  leftoverReceiver: admin.publicKey, quoteMint: NATIVE_MINT, payer: admin.publicKey });
const sig = await sendAndConfirmTransaction(conn, tx, [admin, config], { commitment: 'confirmed' });
console.log('config', config.publicKey.toBase58(), 'tx', sig);
await writeFile('src/config.json', JSON.stringify({ cluster: 'devnet', config: config.publicKey.toBase58(), createdTx: sig }, null, 1));
