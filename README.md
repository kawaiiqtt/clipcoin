# Clipcoin

Prototype of a short-video feed where each trending clip trades like a Solana memecoin. Sample clips and simulated SOL only; no real transactions.

Hosted with GitHub Pages: open `index.html`.

## Mainnet

Clipcoin runs on Solana mainnet through pump.fun. Launches and trades use real SOL.

**RPC key.** The site reads its Solana RPC address from `rpc.json`. Without one it falls back to the public mainnet RPC, which is rate-limited and slow.

1. Create a free key at helius.dev.
2. In Helius, restrict the key to your site's domain (`kawaiiqtt.github.io`), so nobody else can use it.
3. On GitHub, edit `rpc.json` and set `"rpc": "https://mainnet.helius-rpc.com/?api-key=YOUR_KEY"`.

The key is visible in the page, which is why the domain restriction matters.

**Coin data.** Coin images and details are stored permanently on Irys mainnet. Clipcoin finds its coins by the `App-Name: clipcoin` tag, then checks each one on-chain.
