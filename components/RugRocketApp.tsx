"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { GameCanvas, livePersonal } from "./GameCanvas";
import { formatMult, heatPercent } from "@/lib/game/crash";
import {
  THEME_OPTIONS,
  THEME_STORAGE_KEY,
  isThemePreference,
  resolveTheme,
  type ThemePreference,
} from "@/lib/game/themes";
import type { GameSnapshot, PlayerWallet, RoundResult, VrfProof } from "@/lib/game/types";

const PROGRAM_ID =
  process.env.NEXT_PUBLIC_RUG_ROCKET_PROGRAM_ID ||
  "7eBPkKSGuG5zrUA4PpHkHbpopKGzD7Lhbg4yq6yjA9te";

export function RugRocketApp() {
  const { publicKey, connected } = useWallet();
  const { connection } = useConnection();
  const [devnetSol, setDevnetSol] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  const [wallet, setWallet] = useState<PlayerWallet | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [bet, setBet] = useState("0.25");
  const [error, setError] = useState<string | null>(null);
  const [proofOpen, setProofOpen] = useState(false);
  const [lastProof, setLastProof] = useState<VrfProof | null>(null);
  const [er, setEr] = useState<{ ms: number | null; ok: boolean }>({ ms: null, ok: false });
  const [showBots, setShowBots] = useState(true);
  const [dismissedResultRound, setDismissedResultRound] = useState<number | null>(null);
  const [themePref, setThemePref] = useState<ThemePreference>("auto");
  const resultCardRef = useRef<HTMLDivElement | null>(null);
  const joinInFlight = useRef<Promise<string> | null>(null);
  const join = useCallback((mode: "demo" | "wallet", handle: string) => {
    const previous = joinInFlight.current;
    const run = (async () => {
      if (previous) await previous.catch(() => undefined);
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type: "join", handle, mode }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Join failed");
      const id = json.wallet?.id as string | undefined;
      if (!id) throw new Error("Join failed");
      setWallet(json.wallet);
      setSnapshot(json.snapshot);
      setPlayerId(id);
      return id;
    })();
    joinInFlight.current = run;
    return run.finally(() => {
      if (joinInFlight.current === run) joinInFlight.current = null;
    });
  }, []);

  useEffect(() => {
    let closed = false;
    const source = new EventSource("/api/stream");
    source.onmessage = (event) => {
      if (closed) return;
      setSnapshot(JSON.parse(event.data) as GameSnapshot);
    };
    source.onerror = () => {
      fetch("/api/state")
        .then((r) => r.json())
        .then((snap) => {
          if (!closed) setSnapshot(snap);
        })
        .catch(() => undefined);
    };
    return () => {
      closed = true;
      source.close();
    };
  }, []);

  useEffect(() => {
    const load = () => {
      fetch("/api/er-status")
        .then((r) => r.json())
        .then((json) => {
          setEr({ ms: json.er?.ms ?? null, ok: Boolean(json.er?.ok) });
        })
        .catch(() => setEr({ ms: null, ok: false }));
    };
    load();
    const id = window.setInterval(load, 12_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (snapshot?.proof) setLastProof(snapshot.proof);
  }, [snapshot?.proof?.roundId, snapshot?.proof?.hash]);

  useEffect(() => {
    if (!publicKey) {
      setDevnetSol(null);
      return;
    }
    let closed = false;
    connection
      .getBalance(publicKey)
      .then((lamports) => {
        if (!closed) setDevnetSol(lamports / LAMPORTS_PER_SOL);
      })
      .catch(() => {
        if (!closed) setDevnetSol(null);
      });
    return () => {
      closed = true;
    };
  }, [connection, publicKey]);

  useEffect(() => {
    join("demo", "you").catch((error) => {
      setError(error instanceof Error ? error.message : "Join failed");
    });
  }, [join]);

  useEffect(() => {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(saved)) setThemePref(saved);
  }, []);

  const theme = resolveTheme(themePref);

  useEffect(() => {
    if (!playerId) return;
    const refresh = () => {
      fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type: "wallet" }),
      })
        .then((r) => r.json())
        .then((json) => {
          if (json.wallet) setWallet(json.wallet);
          else join("demo", "you").catch(() => undefined);
        })
        .catch(() => undefined);
    };
    refresh();
    const id = window.setInterval(refresh, 20_000);
    return () => window.clearInterval(id);
  }, [playerId, snapshot?.roundId, snapshot?.phase]);

  const me = useMemo(
    () => snapshot?.players.find((p) => p.id === playerId) ?? null,
    [snapshot, playerId],
  );

  const ridingBoost = Boolean(me?.boost && me.status === "riding");
  const personal =
    me?.status === "cashed" && me.cashoutAt
      ? me.cashoutAt
      : snapshot
        ? livePersonal(snapshot, playerId)
        : 1;
  const heat = heatPercent(personal, ridingBoost);
  const countdown = snapshot?.phase === "betting" || snapshot?.phase === "crashed" ? snapshot.countdownMs : 0;
  const lastResult = me?.lastResult ?? null;
  const resultReady =
    Boolean(lastResult) &&
    (snapshot?.phase === "crashed" || (lastResult != null && snapshot != null && lastResult.roundId !== snapshot.roundId));
  const showResult = Boolean(resultReady && lastResult && dismissedResultRound !== lastResult.roundId);

  useEffect(() => {
    if (!showResult) return;
    if (window.innerWidth < 1024) {
      resultCardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [showResult, lastResult?.roundId]);

  async function act(type: string, extra: Record<string, unknown> = {}) {
    setError(null);
    const send = () =>
      fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type, ...extra }),
      });
    try {
      if (!playerId) await join("demo", "you");
      let res = await send();
      let json = await res.json();
      if (res.status === 401) {
        await join("demo", "you");
        res = await send();
        json = await res.json();
      }
      if (!res.ok) {
        setError(json.error || "Action failed");
        return;
      }
      if (json.wallet) setWallet(json.wallet);
      if (json.snapshot) setSnapshot(json.snapshot);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Action failed");
    }
  }

  async function startWallet() {
    if (!publicKey) return;
    await join("wallet", publicKey.toBase58().slice(0, 4) + "…" + publicKey.toBase58().slice(-4));
  }

  const visibleSnapshot =
    snapshot && !showBots
      ? { ...snapshot, players: snapshot.players.filter((player) => !player.bot) }
      : snapshot;
  const riders = visibleSnapshot?.players.filter((p) => p.status !== "idle") ?? [];

  return (
    <div
      className="min-h-screen text-[#E8EEF7]"
      style={{
        background: `radial-gradient(circle at top, ${theme.skyBottom}, ${theme.skyTop} 55%)`,
        ["--theme-accent" as string]: theme.accent,
        ["--theme-alt" as string]: theme.accentAlt,
      }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-black/25 px-4 py-3 backdrop-blur-md">
        <div>
          <div className="font-mono text-xs tracking-[0.28em]" style={{ color: theme.accent }}>
            {theme.name.toUpperCase()}
          </div>
          <h1 className="font-mono text-2xl font-bold tracking-tight">RUG ROCKET</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 font-mono text-[11px] text-white/80">
            <span className="sr-only">Theme</span>
            <select
              value={themePref}
              onChange={(event) => {
                const next = event.target.value;
                if (!isThemePreference(next)) return;
                setThemePref(next);
                window.localStorage.setItem(THEME_STORAGE_KEY, next);
              }}
              className="bg-transparent font-mono text-[11px] text-white outline-none"
            >
              {THEME_OPTIONS.map((option) => (
                <option key={option.id} value={option.id} className="bg-[#0C1018] text-white">
                  {option.id === "auto" ? `Auto · ${themePref === "auto" ? theme.pill : "Live"}` : option.label}
                </option>
              ))}
            </select>
          </label>
          <StatusBadge er={er} accent={theme.accent} />
          <button
            className="rounded px-2 py-1 font-mono text-[10px] text-white/60 hover:text-white/80"
            onClick={() => setProofOpen(true)}
          >
            Verify
          </button>
          <WalletMultiButton />
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-4 p-4 pb-28 lg:grid-cols-[minmax(0,1fr)_320px] lg:pb-4">
        <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/5 shadow-[0_0_40px_rgba(0,0,0,0.35)] backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2 font-mono text-xs text-white/60">
            <span>ROUND #{snapshot?.roundId ?? "—"}</span>
            <span>
              {!snapshot
                ? "SYNCING LOBBY"
                : snapshot.phase === "betting"
                  ? `PREPARE FOR NEXT ROUND ${(countdown / 1000).toFixed(1)}s`
                  : snapshot.phase === "flying"
                    ? "LIVE FLIGHT"
                    : snapshot.phase === "crashed"
                      ? `${theme.crashHeadline} · NEXT IN ${(countdown / 1000).toFixed(1)}s`
                      : theme.crashHeadline}
            </span>
            <span>POT {(snapshot?.pot ?? 0).toFixed(2)} SOL</span>
          </div>
          <div className={`relative w-full ${showResult ? "h-[220px] sm:h-[260px] md:h-[300px]" : "h-[340px] sm:h-[460px] md:h-[560px]"}`}>
            <GameCanvas snapshot={visibleSnapshot} selfId={playerId} theme={theme} />
            {snapshot?.phase === "betting" && (
              <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
                <div
                  className="rounded-full border bg-black/55 px-4 py-2 text-center font-mono text-xs tracking-[0.16em] backdrop-blur-md"
                  style={{ borderColor: `${theme.accent}66`, color: theme.accent }}
                >
                  PREPARE FOR NEXT ROUND · {(countdown / 1000).toFixed(1)}s
                </div>
              </div>
            )}
          </div>
          {showResult && lastResult && (
            <div ref={resultCardRef}>
              <RoundResultCard
                result={lastResult}
                phase={snapshot?.phase ?? "betting"}
                countdownMs={countdown}
                canVerify={Boolean(snapshot?.proof || lastProof)}
                onVerify={() => setProofOpen(true)}
                onClose={() => setDismissedResultRound(lastResult.roundId)}
              />
            </div>
          )}
          <HistoryStrip snapshot={snapshot} />
        </section>

        <aside className="flex flex-col gap-3">
          <div className="sticky bottom-3 z-20 rounded-2xl border border-white/10 bg-[#0C1018]/90 p-4 shadow-[0_0_30px_rgba(0,0,0,0.45)] backdrop-blur-md lg:static">
            <div className="flex items-center justify-between font-mono text-xs text-white/50">
              <span>{wallet ? wallet.handle : "SPECTATOR"}</span>
              <span>{wallet ? `${wallet.balance.toFixed(2)} SOL` : "—"}</span>
            </div>
            <div className="mt-3 font-mono text-4xl" style={{ color: theme.accent }}>{formatMult(personal)}</div>
            <div className="mt-1 font-mono text-xs text-white/50">
              CHART {formatMult(snapshot?.multiplier ?? 1)}
              {ridingBoost ? " · 2x BOOST ARMED" : ""}
            </div>

            <div className="mt-4">
              <div className="mb-1 flex justify-between font-mono text-[10px] tracking-widest text-white/50">
                <span>HEAT</span>
                <span>{ridingBoost ? "PERSONAL RUG WINDOW HALVED" : "NOMINAL"}</span>
              </div>
              <div className="h-2 overflow-hidden rounded bg-white/10">
                <div
                  className={`h-full ${heat > 70 ? "bg-[#FF3B5C]" : "bg-[#FFB020]"}`}
                  style={{ width: `${heat}%` }}
                />
              </div>
            </div>

            <label className="mt-4 block font-mono text-xs text-white/50">BET SIZE</label>
            <input
              value={bet}
              onChange={(e) => setBet(e.target.value)}
              className="mt-1 w-full rounded border border-white/15 bg-black/30 px-3 py-2 font-mono"
            />
            <div className="mt-2 grid grid-cols-3 gap-2">
              {["0.10", "0.25", "1.00"].map((v) => (
                <button
                  key={v}
                  onClick={() => setBet(v)}
                  className="rounded border border-white/10 py-1 font-mono text-xs hover:border-[#14F195]"
                >
                  {v}
                </button>
              ))}
            </div>

            {connected && wallet?.mode !== "wallet" && (
              <button
                onClick={() => startWallet().catch((e) => setError(String(e)))}
                className="mt-3 w-full rounded border border-white/20 py-2 font-mono text-xs"
              >
                PLAY WITH CONNECTED WALLET
              </button>
            )}
            <button
              disabled={snapshot?.phase !== "betting" || me?.status === "betting"}
              onClick={() => act("bet", { amount: Number(bet) })}
              className="mt-3 w-full rounded py-3 font-mono text-sm font-bold text-[#04140C] disabled:opacity-30"
              style={{ background: theme.accent }}
            >
              PLACE BET
            </button>
            <button
              disabled={!playerId || me?.status !== "riding"}
              onClick={() => act("boost")}
              className={`mt-2 w-full rounded py-3 font-mono text-sm font-bold ${
                me?.boost ? "bg-[#FFB020] text-black" : "border border-[#FFB020] text-[#FFB020]"
              } disabled:opacity-30`}
            >
              {ridingBoost ? "2x BOOST ON" : "2x BOOST"}
            </button>
            <button
              disabled={!playerId || me?.status !== "riding"}
              onClick={() => act("cashout")}
              className="mt-2 w-full rounded bg-[#FF3B5C] py-3 font-mono text-sm font-bold text-white disabled:opacity-30"
            >
              CASH OUT
            </button>
            {error && <p className="mt-2 font-mono text-xs text-[#FF3B5C]">{error}</p>}
            {me?.label && snapshot?.phase === "flying" && (
              <p className="mt-2 font-mono text-xs text-[#14F195]">
                {me.cashoutAt ? `${me.cashoutAt.toFixed(2)}x — ${me.label}` : me.label}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur-md">
            <div className="flex items-center justify-between">
              <h2 className="font-mono text-xs tracking-[0.2em] text-white/50">LIVE LOBBY</h2>
              <button
                className="font-mono text-[10px]"
                style={{ color: theme.accent }}
                onClick={() => setShowBots((value) => !value)}
              >
                BOTS {showBots ? "ON" : "OFF"}
              </button>
            </div>
            <ul className="mt-3 max-h-72 space-y-2 overflow-auto">
              {riders.length === 0 && (
                <li className="font-mono text-xs text-white/40">Waiting for the next candle…</li>
              )}
              {riders.map((player) => (
                <li key={player.id} className="flex items-center justify-between font-mono text-xs">
                  <span className="flex items-center gap-2">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ background: `hsl(${player.hue} 75% 58%)` }}
                    />
                    {player.handle}
                    {player.boost ? " ⚡" : ""}
                  </span>
                  <span
                    className={
                      player.status === "cashed"
                        ? "text-[#14F195]"
                        : player.status === "rugged" || player.status === "blown"
                          ? "text-[#FF3B5C]"
                          : "text-white/70"
                    }
                  >
                    {player.status === "cashed"
                      ? `${player.cashoutAt?.toFixed(2)}x`
                      : player.status === "riding" || player.status === "betting"
                        ? `${player.bet.toFixed(2)}`
                        : player.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0C1018] p-4 font-mono text-[11px] leading-5 text-white/55">
            <div>PROGRAM {PROGRAM_ID.slice(0, 8)}…</div>
            <div>ER https://devnet.magicblock.app</div>
            <div>ROUTER https://devnet-router.magicblock.app</div>
            <div>DEVNET https://api.devnet.solana.com</div>
            {connected && publicKey && (
              <div>
                WALLET {publicKey.toBase58().slice(0, 4)}…{publicKey.toBase58().slice(-4)}
                {devnetSol != null ? ` · ${devnetSol.toFixed(3)} SOL` : ""}
              </div>
            )}
            <p className="mt-2">
              Instant Play uses Demo VRF, an off-chain draw with the same crash formula. It is not a
              MagicBlock VRF callback. Wallet mode joins the same live lobby. The on-chain program
              locks the crash point with MagicBlock VRF, then join / boost / cash-out run on the
              Ephemeral Rollup.
            </p>
          </div>
        </aside>
      </main>

      {proofOpen && (snapshot?.proof || lastProof) && (
        <ProofModal
          proof={snapshot?.proof ?? lastProof!}
          history={snapshot?.history ?? []}
          onClose={() => setProofOpen(false)}
        />
      )}
    </div>
  );
}

function RoundResultCard({
  result,
  phase,
  countdownMs,
  canVerify,
  onVerify,
  onClose,
}: {
  result: RoundResult;
  phase: GameSnapshot["phase"];
  countdownMs: number;
  canVerify: boolean;
  onVerify: () => void;
  onClose: () => void;
}) {
  const won = result.outcome === "cashed";
  const net = `${result.net >= 0 ? "+" : ""}${result.net.toFixed(2)} SOL`;
  const prep =
    phase === "betting"
      ? `PREPARE FOR NEXT ROUND · ${(countdownMs / 1000).toFixed(1)}s`
      : phase === "crashed"
        ? `NEXT ROUND IN ${(countdownMs / 1000).toFixed(1)}s`
        : "ROUND IN PROGRESS";

  return (
    <div className="border-t border-white/10 p-3">
      <div
        className={`relative rounded-xl border bg-[#0C1018] px-4 pb-4 pt-5 text-center ${
          won ? "border-[#14F195]/50" : "border-[#FF3B5C]/50"
        }`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close result"
          className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded border border-white/15 font-mono text-xl text-white/80"
        >
          ×
        </button>
        <div className="font-mono text-[10px] tracking-[0.2em] text-white/40">LAST ROUND #{result.roundId}</div>
        {won ? (
          <>
            <div className="mt-2 font-mono text-3xl font-bold tracking-tight text-[#14F195]">YOU WON!</div>
            <div className="mt-1 font-mono text-sm text-[#14F195]/80">
              CASHED OUT @ {result.multiplier.toFixed(2)}x
            </div>
          </>
        ) : (
          <div className="mt-2 font-mono text-3xl font-bold tracking-tight text-[#FF3B5C]">
            RUGGED @ {result.multiplier.toFixed(2)}x
          </div>
        )}
        <div className={`mt-3 font-mono text-5xl font-bold leading-none ${won ? "text-[#14F195]" : "text-[#FF3B5C]"}`}>
          {net}
        </div>
        <div className="mt-4 flex items-center justify-center gap-6 font-mono text-sm text-white/80">
          <span>BET {result.bet.toFixed(2)} SOL</span>
          <span>PAYOUT {result.payout.toFixed(2)} SOL</span>
        </div>
        <p className="mt-3 font-mono text-[10px] tracking-[0.14em] text-white/45">{prep}</p>
        <button
          type="button"
          onClick={onClose}
          className="mt-4 w-full rounded bg-white/10 py-3 font-mono text-sm font-bold text-white"
        >
          Ready for Next Round
        </button>
        {canVerify && (
          <button
            type="button"
            onClick={onVerify}
            className="mt-2 inline-flex min-h-11 items-center justify-center rounded-full border border-white/10 px-4 font-mono text-[11px] tracking-[0.08em] text-white/55 hover:text-white/80"
          >
            ✓ Provably Fair · Verify
          </button>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ er, accent }: { er: { ms: number | null; ok: boolean }; accent: string }) {
  return (
    <div className="rounded border px-2 py-1 font-mono text-[10px]" style={{ borderColor: `${accent}66`, color: accent }}>
      ER {er.ok ? "LIVE" : "PING"} · RPC {er.ms != null ? `${er.ms}ms` : "—"} · EXEC
      TARGET {"<"}50ms · ZERO-FEE · MAGICBLOCK
    </div>
  );
}

function HistoryStrip({ snapshot }: { snapshot: GameSnapshot | null }) {
  return (
    <div className="flex gap-2 overflow-x-auto border-t border-white/10 px-3 py-2">
      {(snapshot?.history ?? []).map((item) => (
        <div
          key={item.roundId}
          className={`shrink-0 rounded px-2 py-1 font-mono text-xs ${
            item.crashPoint < 2 ? "bg-[#FF3B5C]/20 text-[#FF3B5C]" : "bg-[#14F195]/15 text-[#14F195]"
          }`}
        >
          {item.crashPoint.toFixed(2)}x
        </div>
      ))}
    </div>
  );
}

function ProofModal({
  proof,
  history,
  onClose,
}: {
  proof: VrfProof;
  history: GameSnapshot["history"];
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 md:items-center">
      <div className="w-full max-w-xl rounded-xl border border-[#14F195]/30 bg-[#0C1018] p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-sm tracking-[0.2em] text-[#14F195]">PROVABLY FAIR VRF</h2>
          <button onClick={onClose} className="font-mono text-xs text-white/60">
            CLOSE
          </button>
        </div>
        <p
          className={`mt-3 rounded border px-3 py-2 font-mono text-xs ${
            proof.source === "demo-vrf"
              ? "border-[#FFB020]/50 text-[#FFB020]"
              : "border-[#14F195]/50 text-[#14F195]"
          }`}
        >
          {proof.source === "demo-vrf"
            ? "Demo VRF — Instant Play. This round used an off-chain demo draw. It is not an on-chain MagicBlock VRF callback."
            : "On-chain MagicBlock VRF — Solana Devnet. This crash point came from a MagicBlock VRF callback."}
        </p>
        <dl className="mt-4 space-y-2 font-mono text-xs">
          <Row label="ROUND" value={String(proof.roundId)} />
          <Row
            label="SOURCE"
            value={
              proof.source === "demo-vrf"
                ? "Demo VRF — Instant Play"
                : "On-chain MagicBlock VRF — Solana Devnet"
            }
          />
          <Row label="QUEUE" value={proof.queue} />
          <Row label="CALLER SEED" value={proof.callerSeed} />
          <Row label="VRF BYTES" value={proof.randomness} />
          <Row label="SHA-256" value={proof.hash} />
          <Row label="CRASH" value={`${proof.crashPoint.toFixed(2)}x`} />
          <Row label="DERIVATION" value={proof.derivation} />
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          {history.map((item) => (
            <span key={item.roundId} className="rounded bg-white/5 px-2 py-1 font-mono text-[10px]">
              #{item.roundId} {item.crashPoint.toFixed(2)}x
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-white/40">{label}</dt>
      <dd className="break-all text-white/85">{value}</dd>
    </div>
  );
}
