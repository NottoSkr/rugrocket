# Rug Rocket

Real-time multiplayer Solana crash game for **MagicBlock Solana Blitz v11** (*Play the Market: Entertainment Finance*).

The rocket rides a live green pump.fun-style candle. Everyone in the lobby shares the same round. Cash out and your handle ejects with a parachute. Stay too long and the red god-candle prints **DEV DUMPED**. Mid-flight **2x BOOST** doubles your personal climb. A boosted rider overheats at an independent hidden heat threshold.

## Play

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

- Opening the app seats the player automatically with **10.00 test SOL**. No wallet or join button is required. If a restart drops the seat, the next bet rejoins a fresh seat and retries.
- Live trench bots bet, boost, eject, and get rugged so a solo judge still sees a full lobby. Toggle bots from the lobby panel.
- Phantom / Solflare connect on **Solana Devnet**. The HUD talks to MagicBlock ER `https://devnet.magicblock.app` and Magic Router `https://devnet-router.magicblock.app`.

Round loop: 5s post-crash cooldown, 6s **PREPARE FOR NEXT ROUND** betting window, shared flight, crash, then the next candle. A player's last-round result card stays open until they close it or the next round begins. The card leads with the win or loss and net P&L. Fairness proof stays behind a small **Provably Fair · Verify** control.

The lobby holds up to **100** riders, and the server holds at most **400** seated players across every room. The round pot is every live bet plus any rollover jackpot. Survivors split **98%** of that pot by locked weight (`bet × cash-out multiplier`, including **2x BOOST**). Payouts use floor math so the round never pays more than its own distributable pot. If nobody cashes out, the entire pot rolls into the next round and the HUD shows a jackpot flight banner. Mid-flight, a cash-out locks the multiplier and shows a live estimated payout; the result card shows the settled payout, share of the pot, and net P&L.

## MagicBlock architecture

Judges care about two MagicBlock primitives. Both are implemented in `programs/rug-rocket`.

### Ephemeral Rollups

Public ER validators still run MagicBlock validator **1.1.1**, so the program pins `ephemeral-rollups-sdk` **0.18.2** (the 0.20 line targets validator 2.0 / `devnet-us` only).

1. Base layer creates the `Round` PDA and `PlayerBet` PDAs, escrows SOL in the vault, and requests VRF.
2. `delegate_round` / `delegate_bet` call `delegate_pda` and hand those accounts to an ER validator (`MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57` on `devnet-as`, or the validator passed in remaining accounts).
3. On the rollup, `join_round`, `toggle_boost`, and `cash_out` execute with ER latency and zero user fees.
4. `commit_round` calls `commit_accounts`. After the crash, `undelegate_round` calls `commit_and_undelegate_accounts` so final state lands back on Solana Devnet.
5. `close_round_pot` locks this round's distributable amount or rolls a zero-survivor pot into the jackpot. `settle_payout` then pays each survivor from that round's own reserve. A payout cannot spend another active round's locked deposits. `finalize_round` releases only `pot - rollover_out - committed survivor payouts` (protocol fee plus rounding dust) after every survivor has settled, and it can run once.

`#[ephemeral]` injects the undelegation callback. `#[delegate]` and `#[commit]` inject the MagicBlock account metas.

### VRF crash point

`request_randomness` CPIs into MagicBlock VRF. The callback `callback_crash` is gated by `#[vrf_callback]`, so only this program's scoped VRF identity can land the draw. The callback stores `crash_commitment = hash(vrf_output, round_id, server_salt)` and leaves `crash_point_bps` at 0. `crash_round` verifies that commitment and reveals `crash_point_bps` only when the round crashes.

- Base-layer queue: `Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh`
- ER queue: `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`

Crash derivation (same in Rust and TypeScript):

1. Read the first 8 VRF bytes as a little-endian `u64`.
2. If `sample % 33 == 0`, the round insta-rugs at `1.00x`.
3. Otherwise `crash_bps = max(100, (2^32 * 99) / ((sample >> 32) + 1))`, capped at `10_000.00x`.

The proof drawer shows the caller seed, VRF bytes, SHA-256, crash point, and derivation after every round. Instant Play labels that drawer **Demo VRF — Instant Play** because the live lobby uses a locally generated 32-byte draw with the same formula. An on-chain round labels the drawer **On-chain MagicBlock VRF — Solana Devnet**.

Each browser gets a signed HttpOnly client cookie. New-seat rate limits, the one-seat budget, action limits, cash-out limits, and live-feed limits are counted per client cookie. When the hosting proxy supplies a trusted client address, the same limits also apply per connection, so a new or cleared cookie does not reset that budget. A missing address does not fall back to one shared key. A seat resumes when the caller presents that seat's signed session cookie, or when the same client cookie already owns that seat. A peer key never resumes another player's seat. A stale cookie never attaches to another player's seat. Idle sessions drop after 90 seconds, and cleanup removes the seat from the player map, the session map, and the client seat index. The Trench Bots toggle is a local view filter and does not change the shared lobby. The live feed hides the crash point, crash time, and VRF proof until the round crashes.

Chart multipliers stop at the 10,000.00x cap in both the TypeScript engine and the Anchor program, using checked math so a long flight cannot overflow or truncate.

`initialize` accepts only the program upgrade authority. Round delegation, commit, and undelegation require the config authority. `refund_escrow` returns unjoined deposits, excess escrow, and stakes stuck in a stalled round, and only from that round's reserve.

### 2x BOOST

While riding, a player can toggle boost:

- Personal multiplier = `1 + (chart - 1) * 2`
- A boosted rider overheats at an independent hidden heat threshold, drawn above the multiplier at the moment boost turns on
- The HUD heat meter rises faster under boost

## Program layout

| Account | Seeds | Role |
| --- | --- | --- |
| `Config` | `["config"]` | Authority and next round id |
| Vault | `["vault"]` | Escrowed lamports |
| `Round` | `["round", round_id]` | Status, crash commitment, and the crash point after reveal |
| `PlayerBet` | `["bet", round, player]` | Stake, boost, cash-out, payout |

Instructions: `initialize`, `open_round`, `request_randomness`, `callback_crash`, `prepare_bet`, `deposit`, `join_round`, `toggle_boost`, `start_flight`, `cash_out`, `crash_round`, `close_round_pot`, `settle_payout`, `finalize_round`, `refund_escrow`, `delegate_round`, `delegate_bet`, `commit_round`, `undelegate_round`, `commit_bet`, `undelegate_bet`.

Program id: `7eBPkKSGuG5zrUA4PpHkHbpopKGzD7Lhbg4yq6yjA9te`

The matching program keypair stays local at `keys/rug_rocket-keypair.json` and is gitignored. `scripts/deploy-devnet.sh` copies it into `target/deploy` before `anchor deploy`.

## Build and deploy

Toolchain used here: Rust 1.89, Solana 3.1.10, Anchor 1.0.2.

```bash
# unit tests for crash math
npm run anchor:test

# compile the SBF program
anchor build

# deploy to Devnet (needs a funded ~/.config/solana/id.json)
bash scripts/deploy-devnet.sh
```

The program compiles to `target/deploy/rug_rocket.so`. The IDL is checked in at `idl/rug_rocket.json`.

This environment built the program and passed the crash-math unit tests. The public Devnet faucet returned a rate-limit error, so the program is not deployed yet. Fund `~/.config/solana/id.json` from [https://faucet.solana.com](https://faucet.solana.com) and rerun the script.

## Web stack

Next.js App Router, TypeScript, Tailwind CSS, HTML5 canvas at 60fps, SSE lobby state with a polling fallback, Solana Wallet Adapter.

The live lobby is the shared multiplayer session for the hosted demo. The Anchor program is the on-chain settlement and MagicBlock execution path.
