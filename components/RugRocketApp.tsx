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

const QUICK_BETS = ["0.10", "0.25", "1.00"] as const;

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
  const [clientReady, setClientReady] = useState(false);
  const [lobbyOpen, setLobbyOpen] = useState(false);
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
    fetch("/api/state", { credentials: "same-origin" })
      .then((response) => response.json())
      .then((snap) => {
        if (!closed) {
          setSnapshot(snap as GameSnapshot);
          setClientReady(true);
        }
      })
      .catch(() => {
        if (!closed) setClientReady(true);
      });
    return () => {
      closed = true;
    };
  }, []);

  useEffect(() => {
    if (!clientReady) return;
    let closed = false;
    const source = new EventSource("/api/stream");
    source.onmessage = (event) => {
      if (closed) return;
      setSnapshot(JSON.parse(event.data) as GameSnapshot);
    };
    source.onerror = () => {
      fetch("/api/state", { credentials: "same-origin" })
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
  }, [clientReady]);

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
    if (!clientReady) return;
    join("demo", "you").catch((error) => {
      setError(error instanceof Error ? error.message : "Join failed");
    });
  }, [clientReady, join]);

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
  const flying = snapshot?.phase === "flying";
  const canBet = snapshot?.phase === "betting" && me?.status !== "betting";
  const canRide = Boolean(playerId && me?.status === "riding");
  const maxBet = wallet ? wallet.balance.toFixed(2) : "0.00";
  const jackpot = (snapshot?.carryoverJackpot ?? 0) > 0;

  return (
    <div
      className="flex h-[100dvh] flex-col overflow-hidden text-[#E8EEF7]"
      style={{
        background: `radial-gradient(120% 80% at 50% -10%, ${theme.skyBottom}, #080B12 58%)`,
        ["--theme-accent" as string]: theme.accent,
        ["--theme-alt" as string]: theme.accentAlt,
      }}
    >
      <header className="shrink-0 border-b border-white/[0.08] bg-[#080B12]/80 px-3 py-2 backdrop-blur-xl sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-[10px] font-semibold tracking-[0.18em]" style={{ color: theme.accent }}>
              {theme.name}
            </div>
            <h1 className="font-display text-[20px] font-bold leading-none tracking-tight sm:text-2xl">
              Rug Rocket
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <label className="pill max-w-[132px] cursor-pointer text-[11px] font-semibold text-white/80">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: theme.accent }} />
              <span className="sr-only">Theme</span>
              <select
                value={themePref}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!isThemePreference(next)) return;
                  setThemePref(next);
                  window.localStorage.setItem(THEME_STORAGE_KEY, next);
                }}
                className="max-w-[104px] truncate bg-transparent text-[11px] font-semibold text-white outline-none"
              >
                {THEME_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id} className="bg-[#0E131F] text-white">
                    {option.id === "auto" ? `Auto · ${themePref === "auto" ? theme.pill : "Live"}` : option.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="pill tabular text-[11px] font-semibold text-white/85">
              {wallet ? `${wallet.balance.toFixed(2)}` : "—"}
              <span className="text-white/40">SOL</span>
            </div>
            <div className="hidden sm:block">
              <WalletMultiButton />
            </div>
          </div>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5 overflow-x-auto">
          <div className="pill shrink-0 tabular text-[11px] font-semibold text-white/85">
            <span className="text-white/45">Pot</span>
            {(snapshot?.pot ?? 0).toFixed(2)}
          </div>
          {jackpot && (
            <div className="pill shrink-0 tabular text-[11px] font-semibold text-[#FFB020]">
              Jackpot +{(snapshot?.carryoverJackpot ?? 0).toFixed(2)}
            </div>
          )}
          <div className="pill shrink-0 tabular text-[11px] font-semibold text-white/80">
            {snapshot?.survivorCount ?? 0} safe
            <span className="text-white/30">·</span>
            {snapshot?.riderCount ?? 0}/{snapshot?.lobbyCapacity ?? 100}
          </div>
          <button
            type="button"
            className="pill shrink-0 text-[11px] font-semibold text-white/70 lg:hidden"
            onClick={() => setLobbyOpen(true)}
          >
            Lobby
          </button>
          <StatusBadge er={er} accent={theme.accent} />
          <button
            type="button"
            className="pill hidden shrink-0 text-[11px] font-semibold text-white/70 sm:inline-flex"
            onClick={() => setProofOpen(true)}
          >
            Verify
          </button>
        </div>
      </header>

      <main className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-2 px-2 pb-2 pt-2 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-3 lg:px-4 lg:pb-4">
        <section className="glass-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-[22px]">
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2 text-[11px] font-semibold text-white/55">
            <span className="tabular">Round {snapshot?.roundId ?? "—"}</span>
            <span className="truncate text-white/70">
              {!snapshot
                ? "Syncing lobby"
                : snapshot.phase === "betting"
                  ? `Prepare · ${(countdown / 1000).toFixed(1)}s`
                  : snapshot.phase === "flying"
                    ? "Live flight"
                    : `${theme.crashHeadline} · ${(countdown / 1000).toFixed(1)}s`}
            </span>
            <span className="tabular text-white/40">
              {snapshot?.riderCount ?? 0} riding
            </span>
          </div>
          <div className="relative min-h-0 flex-1">
            <GameCanvas snapshot={visibleSnapshot} selfId={playerId} theme={theme} />
            {jackpot && (snapshot?.phase === "betting" || snapshot?.phase === "flying") && (
              <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
                <div className="rounded-full border border-[#FFB020]/50 bg-[#1a1204]/70 px-4 py-1.5 text-center text-[11px] font-semibold tracking-[0.08em] text-[#FFB020] shadow-[0_0_24px_rgba(255,176,32,0.28)] backdrop-blur-md">
                  Jackpot flight · +{(snapshot?.carryoverJackpot ?? 0).toFixed(2)} SOL rollover
                </div>
              </div>
            )}
            {snapshot?.phase === "betting" && !jackpot && (
              <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
                <div
                  className="rounded-full border bg-black/45 px-4 py-1.5 text-center text-[11px] font-semibold tracking-[0.08em] backdrop-blur-md"
                  style={{ borderColor: `${theme.accent}55`, color: theme.accent }}
                >
                  Prepare for next round · {(countdown / 1000).toFixed(1)}s
                </div>
              </div>
            )}
            {showResult && lastResult && (
              <div className="absolute inset-0 z-20 flex items-end bg-black/35 p-2 backdrop-blur-[2px] sm:items-center sm:justify-center sm:p-4">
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
          </div>
          <div className="shrink-0">
            <HistoryStrip snapshot={snapshot} />
          </div>
        </section>

        <aside className="flex shrink-0 flex-col gap-2 lg:min-h-0">
          <div className="glass-panel rounded-[22px] p-2.5 lg:p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-semibold text-white/55">
                {ridingBoost ? "Boost live" : flying ? "Riding" : "Ready"}
                <span className="mx-1.5 text-white/25">·</span>
                <span className="tabular text-white/80">Chart {formatMult(snapshot?.multiplier ?? 1)}</span>
              </div>
              <div className="hidden font-display tabular text-2xl font-bold leading-none lg:block" style={{ color: theme.accent }}>
                {formatMult(personal)}
              </div>
            </div>

            <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full ${heat > 70 ? "bg-[#FF3B5C]" : "bg-[#FFB020]"}`}
                style={{ width: `${Math.max(4, heat)}%` }}
              />
            </div>

            {!flying && (
              <>
                <div className="mt-2 flex items-center rounded-2xl border border-white/[0.08] bg-black/25 px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <span className="mr-2 text-[11px] font-semibold text-white/40">Bet</span>
                  <input
                    value={bet}
                    onChange={(e) => setBet(e.target.value)}
                    inputMode="decimal"
                    className="tabular w-full bg-transparent text-base font-semibold outline-none"
                  />
                  <span className="text-[11px] font-semibold text-white/40">SOL</span>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1.5">
                  {QUICK_BETS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      data-active={bet === value}
                      onClick={() => setBet(value)}
                      className="chip tabular py-2 text-[12px] font-semibold"
                    >
                      {value}
                    </button>
                  ))}
                  <button
                    type="button"
                    data-active={bet === maxBet}
                    onClick={() => setBet(maxBet)}
                    className="chip py-2 text-[12px] font-semibold"
                  >
                    Max
                  </button>
                </div>
              </>
            )}

            {connected && wallet?.mode !== "wallet" && (
              <button
                onClick={() => startWallet().catch((e) => setError(String(e)))}
                className="chip mt-3 w-full py-2 text-[12px] font-semibold"
              >
                Play with connected wallet
              </button>
            )}

            {flying ? (
              <>
              <div className="mt-2 flex items-center justify-between rounded-2xl border border-white/[0.08] bg-black/25 px-3 py-2 text-[12px] font-semibold text-white/70">
                <span>Stake</span>
                <span className="tabular">{(me?.bet ?? 0).toFixed(2)} SOL</span>
              </div>
              <div className="mt-2 grid grid-cols-[1fr_108px] gap-2">
                <button
                  disabled={!canRide}
                  onClick={() => act("cashout")}
                  className="btn-cta btn-cash py-3 text-[15px]"
                >
                  Cash out
                  <span className="tabular ml-1.5 text-[13px] font-semibold opacity-80">
                    {formatMult(personal)}
                  </span>
                </button>
                <button
                  disabled={!canRide}
                  data-armed={ridingBoost}
                  onClick={() => act("boost")}
                  className="btn-boost flex flex-col items-center justify-center gap-0.5 py-2 text-[12px] font-bold"
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      ridingBoost ? "bg-[#1a1204] shadow-[0_0_8px_#1a1204]" : "bg-[#FFB020]/70"
                    }`}
                  />
                  {ridingBoost ? "Boost on" : "2x Boost"}
                </button>
              </div>
              </>
            ) : (
              <button
                disabled={!canBet}
                onClick={() => act("bet", { amount: Number(bet) })}
                className="btn-cta btn-bet mt-2 w-full py-3 text-[15px]"
              >
                Place bet
                <span className="tabular ml-1.5 text-[13px] font-semibold opacity-80">{bet} SOL</span>
              </button>
            )}

            {error && <p className="mt-2 text-xs font-medium text-[#FF8A9A]">{error}</p>}
            {me?.label && snapshot?.phase === "flying" && (
              <p className="mt-2 text-xs font-medium text-[#7dffc8]">
                {me.cashoutAt
                  ? `Locked ${me.cashoutAt.toFixed(2)}x · ${me.label} · est ${me.payout.toFixed(2)} SOL`
                  : me.label}
              </p>
            )}
          </div>

          <div className="glass-panel hidden min-h-0 flex-1 flex-col overflow-hidden rounded-[22px] p-4 lg:flex">
            <LobbyPanel
              riders={riders}
              riderCount={snapshot?.riderCount ?? 0}
              capacity={snapshot?.lobbyCapacity ?? 100}
              showBots={showBots}
              accent={theme.accent}
              onToggleBots={() => setShowBots((value) => !value)}
            />
            <div className="mt-3 border-t border-white/[0.08] pt-3 text-[11px] leading-5 text-white/40">
              <div>Program {PROGRAM_ID.slice(0, 8)}…</div>
              <div>MagicBlock ER · Devnet</div>
              {connected && publicKey && (
                <div className="tabular">
                  Wallet {publicKey.toBase58().slice(0, 4)}…{publicKey.toBase58().slice(-4)}
                  {devnetSol != null ? ` · ${devnetSol.toFixed(3)} SOL` : ""}
                </div>
              )}
            </div>
          </div>
        </aside>
      </main>

      {lobbyOpen && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/55 p-3 lg:hidden">
          <div className="glass-panel max-h-[70dvh] w-full overflow-hidden rounded-[22px] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Live lobby</h2>
              <button type="button" className="text-xs font-semibold text-white/60" onClick={() => setLobbyOpen(false)}>
                Close
              </button>
            </div>
            <LobbyPanel
              riders={riders}
              riderCount={snapshot?.riderCount ?? 0}
              capacity={snapshot?.lobbyCapacity ?? 100}
              showBots={showBots}
              accent={theme.accent}
              onToggleBots={() => setShowBots((value) => !value)}
            />
            <div className="mt-4">
              <WalletMultiButton />
            </div>
          </div>
        </div>
      )}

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

function LobbyPanel({
  riders,
  riderCount,
  capacity,
  showBots,
  accent,
  onToggleBots,
}: {
  riders: GameSnapshot["players"];
  riderCount: number;
  capacity: number;
  showBots: boolean;
  accent: string;
  onToggleBots: () => void;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold tracking-[0.16em] text-white/45">
          Live lobby {riderCount}/{capacity}
        </h2>
        <button className="text-[11px] font-semibold" style={{ color: accent }} onClick={onToggleBots}>
          Bots {showBots ? "on" : "off"}
        </button>
      </div>
      <ul className="mt-3 max-h-56 space-y-2 overflow-auto lg:max-h-none lg:flex-1">
        {riders.length === 0 && <li className="text-xs text-white/40">Waiting for the next candle…</li>}
        {riders.map((player) => (
          <li key={player.id} className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-2 font-medium">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: `hsl(${player.hue} 75% 58%)` }}
              />
              {player.handle}
              {player.boost ? " · 2x" : ""}
            </span>
            <span
              className={`tabular font-semibold ${
                player.status === "cashed"
                  ? "text-[#14F195]"
                  : player.status === "rugged" || player.status === "blown"
                    ? "text-[#FF3B5C]"
                    : "text-white/70"
              }`}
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
    </>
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
      ? `Prepare for next round · ${(countdownMs / 1000).toFixed(1)}s`
      : phase === "crashed"
        ? `Next round in ${(countdownMs / 1000).toFixed(1)}s`
        : "Round in progress";

  return (
    <div className="glass-panel relative w-full max-w-md rounded-[22px] px-4 pb-4 pt-5 text-center">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close result"
        className="absolute right-2 top-2 flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] text-xl text-white/80"
      >
        ×
      </button>
      <div className="text-[10px] font-semibold tracking-[0.18em] text-white/40">Last round {result.roundId}</div>
      {won ? (
        <>
          <div className="mt-2 font-display text-3xl font-bold tracking-tight text-[#14F195]">You won</div>
          <div className="mt-1 text-sm font-medium text-[#14F195]/80">
            Cashed out @ {result.multiplier.toFixed(2)}x
          </div>
        </>
      ) : (
        <div className="mt-2 font-display text-3xl font-bold tracking-tight text-[#FF3B5C]">
          Rugged @ {result.multiplier.toFixed(2)}x
        </div>
      )}
      <div className={`mt-3 font-display tabular text-5xl font-bold leading-none ${won ? "text-[#14F195]" : "text-[#FF3B5C]"}`}>
        {net}
      </div>
      <div className="mt-4 flex items-center justify-center gap-6 text-sm font-medium text-white/80">
        <span className="tabular">Bet {result.bet.toFixed(2)} SOL</span>
        <span className="tabular">Payout {result.payout.toFixed(2)} SOL</span>
      </div>
      {won && (
        <div className="mt-2 text-xs font-semibold tracking-[0.08em] text-white/55">
          Share {result.sharePct.toFixed(2)}% of the PvP pot
        </div>
      )}
      <p className="mt-3 text-[11px] font-medium tracking-[0.08em] text-white/45">{prep}</p>
      <button type="button" onClick={onClose} className="btn-cta btn-bet mt-4 w-full py-3 text-sm">
        Ready for next round
      </button>
      {canVerify && (
        <button
          type="button"
          onClick={onVerify}
          className="mt-2 inline-flex min-h-11 items-center justify-center rounded-full border border-white/[0.08] px-4 text-[11px] font-semibold tracking-[0.06em] text-white/55 hover:text-white/80"
        >
          Provably fair · Verify
        </button>
      )}
    </div>
  );
}

function StatusBadge({ er, accent }: { er: { ms: number | null; ok: boolean }; accent: string }) {
  return (
    <div className="pill hidden shrink-0 text-[10px] font-semibold md:inline-flex" style={{ color: accent }}>
      ER {er.ok ? "live" : "ping"} · {er.ms != null ? `${er.ms}ms` : "—"}
    </div>
  );
}

function HistoryStrip({ snapshot }: { snapshot: GameSnapshot | null }) {
  return (
    <div className="flex shrink-0 gap-1.5 overflow-x-auto px-3 py-1.5">
      {(snapshot?.history ?? []).map((item) => (
        <div
          key={item.roundId}
          className={`tabular shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
            item.crashPoint < 2
              ? "bg-[#FF3B5C]/15 text-[#FF8A9A] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
              : "bg-[#14F195]/12 text-[#7dffc8] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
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
      <div className="glass-panel w-full max-w-xl rounded-[22px] p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-[0.16em] text-[#14F195]">Provably fair VRF</h2>
          <button onClick={onClose} className="text-xs font-semibold text-white/60">
            Close
          </button>
        </div>
        <p
          className={`mt-3 rounded-2xl border px-3 py-2 text-xs ${
            proof.source === "demo-vrf"
              ? "border-[#FFB020]/40 text-[#FFB020]"
              : "border-[#14F195]/40 text-[#14F195]"
          }`}
        >
          {proof.source === "demo-vrf"
            ? "Demo VRF — Instant Play. This round used an off-chain demo draw. It is not an on-chain MagicBlock VRF callback."
            : "On-chain MagicBlock VRF — Solana Devnet. This crash point came from a MagicBlock VRF callback."}
        </p>
        <dl className="mt-4 space-y-2 text-xs">
          <Row label="Round" value={String(proof.roundId)} />
          <Row
            label="Source"
            value={
              proof.source === "demo-vrf"
                ? "Demo VRF — Instant Play"
                : "On-chain MagicBlock VRF — Solana Devnet"
            }
          />
          <Row label="Queue" value={proof.queue} />
          <Row label="Caller seed" value={proof.callerSeed} />
          <Row label="VRF bytes" value={proof.randomness} />
          <Row label="SHA-256" value={proof.hash} />
          <Row label="Crash" value={`${proof.crashPoint.toFixed(2)}x`} />
          <Row label="Derivation" value={proof.derivation} />
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          {history.map((item) => (
            <span key={item.roundId} className="rounded-full bg-white/5 px-2 py-1 text-[10px] font-semibold">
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
