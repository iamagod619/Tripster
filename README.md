# Tripwire

Risk guards for Hyperliquid positions. This version is a static web app:

- Live market table from Hyperliquid's public info API (mark, oracle, funding, depth within 0.5% of mid, slippage for a $100k buy).
- Read-only position watcher for any Hyperliquid address, with distance to liquidation.
- Guards saved in the browser that alert you when a position gets too close to liquidation.

No keys, no wallet connection, no orders. The Elysium contracts (reads through the HyperCore market-data precompile, reduce-only intents through ElysiumCoreWriter) come next, once Elysium publishes those interfaces.

## Deploy on Vercel

No build step. Either:

1. Push this folder to a GitHub repo, then in Vercel choose Add New › Project, import the repo, keep Framework Preset as "Other", and press Deploy.
2. Or from a computer with Node: `npx vercel` inside this folder, then `npx vercel --prod`.
