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
import { PUBLIC_ROOM, normalizeRoomId } from "@/lib/game/rooms";
import type { GameSnapshot, PlayerWallet, RoundResult, VrfProof } from "@/lib/game/types";

const PROGRAM_ID =
  process.env.NEXT_PUBLIC_RUG_ROCKET_PROGRAM_ID ||
  "7eBPkKSGuG5zrUA4PpHkHbpopKGzD7Lhbg4yq6yjA9te";

const QUICK_BETS = ["0.10", "0.25", "1.00"] as const;
const HOLD_STORAGE_KEY = "rug-rocket-hold-to-fly";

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
  const [roomId, setRoomId] = useState(PUBLIC_ROOM);
  const [roomsOpen, setRoomsOpen] = useState(false);
  const [roomCode, setRoomCode] = useState("");
  const [holdToFly, setHoldToFly] = useState(false);
  const [holding, setHolding] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [cashPending, setCashPending] = useState(false);
  const [firstRound, setFirstRound] = useState<number | null>(null);
  const holdArmed = useRef(false);
  const cashSentAt = useRef(0);
  const cashRequested = useRef(false);
  const joinInFlight = useRef<Promise<string> | null>(null);
  const betInFlight = useRef(false);
  const roomRef = useRef(roomId);
  const seenRound = useRef<number | null>(null);
  roomRef.current = roomId;

  function acceptSnapshot(next: GameSnapshot | null | undefined) {
    if (!next?.roomId) return;
    setSnapshot((prev) => {
      if (prev && next.serverTime < prev.serverTime) return prev;
      if (!next.you && prev?.you) {
        const carried = next.players.find((player) => player.id === prev.you?.id) ?? null;
        return { ...next, you: carried };
      }
      return next;
    });
    if (next.you?.id) setPlayerId(next.you.id);
  }

  function applyActionPayload(json: {
    wallet?: PlayerWallet | null;
    snapshot?: GameSnapshot;
    you?: GameSnapshot["you"];
  }) {
    if (json.wallet) {
      setWallet(json.wallet);
      if (json.wallet.id) setPlayerId(json.wallet.id);
    }
    if (json.you?.id) setPlayerId(json.you.id);
    if (json.snapshot) acceptSnapshot(json.snapshot);
  }

  const join = useCallback((mode: "demo" | "wallet", handle: string, room = roomRef.current) => {
    const previous = joinInFlight.current;
    const run = (async () => {
      if (previous) await previous.catch(() => undefined);
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type: "join", handle, mode, room }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Join failed");
      const id = (json.you?.id || json.wallet?.id) as string | undefined;
      if (!id) throw new Error("Join failed");
      applyActionPayload(json);
      setPlayerId(id);
      return id;
    })();
    joinInFlight.current = run;
    return run.finally(() => {
      if (joinInFlight.current === run) joinInFlight.current = null;
    });
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = normalizeRoomId(params.get("room"));
    if (requested) setRoomId(requested);
    const savedHold = window.localStorage.getItem(HOLD_STORAGE_KEY);
    if (savedHold === "1") setHoldToFly(true);
  }, []);

  useEffect(() => {
    let closed = false;
    fetch(`/api/state?room=${encodeURIComponent(roomId)}`, { credentials: "same-origin" })
      .then(async (response) => {
        const snap = await response.json();
        if (!response.ok) throw new Error(snap.error || "Room not found");
        return snap as GameSnapshot;
      })
      .then((snap) => {
        if (!closed) {
          setSnapshot(snap);
          setClientReady(true);
        }
      })
      .catch(() => {
        if (!closed) {
          if (roomId !== PUBLIC_ROOM) {
            setRoomId(PUBLIC_ROOM);
            setError("Room not found");
          }
          setClientReady(true);
        }
      });
    return () => {
      closed = true;
    };
  }, [roomId]);

  useEffect(() => {
    if (!clientReady) return;
    let closed = false;
    let source: EventSource | null = null;
    let lastMessageAt = Date.now();

    const pullState = () => {
      fetch(`/api/state?room=${encodeURIComponent(roomId)}`, { credentials: "same-origin" })
        .then((r) => r.json())
        .then((snap) => {
          if (!closed) acceptSnapshot(snap as GameSnapshot);
        })
        .catch(() => undefined);
    };

    const connect = () => {
      source?.close();
      source = new EventSource(`/api/stream?room=${encodeURIComponent(roomId)}`);
      source.onmessage = (event) => {
        if (closed) return;
        lastMessageAt = Date.now();
        acceptSnapshot(JSON.parse(event.data) as GameSnapshot);
      };
      source.onerror = () => {
        pullState();
      };
    };

    connect();
    const watch = window.setInterval(() => {
      if (closed) return;
      if (Date.now() - lastMessageAt < 1_200) return;
      pullState();
      if (Date.now() - lastMessageAt > 3_500) {
        lastMessageAt = Date.now();
        connect();
      }
    }, 800);

    return () => {
      closed = true;
      window.clearInterval(watch);
      source?.close();
    };
  }, [clientReady, roomId, playerId]);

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
  }, [clientReady, join, roomId]);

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
        body: JSON.stringify({ type: "wallet", room: roomId }),
      })
        .then((r) => r.json())
        .then((json) => {
          if (json.wallet) applyActionPayload(json);
          else join("demo", "you").catch(() => undefined);
        })
        .catch(() => undefined);
    };
    refresh();
    const id = window.setInterval(refresh, 20_000);
    return () => window.clearInterval(id);
  }, [playerId, roomId, snapshot?.roundId, snapshot?.phase]);

  const me = useMemo(() => {
    if (snapshot?.you) return snapshot.you;
    return snapshot?.players.find((p) => p.id === playerId) ?? null;
  }, [snapshot, playerId]);

  const ridingBoost = Boolean(me?.boost && me.status === "riding");
  const personal =
    me?.status === "cashed" && me.cashoutAt
      ? me.cashoutAt
      : snapshot
        ? livePersonal(snapshot, me?.id ?? playerId)
        : 1;
  const heat = heatPercent(personal, ridingBoost);
  const countdown = snapshot?.phase === "betting" || snapshot?.phase === "crashed" ? snapshot.countdownMs : 0;
  const lastResult = me?.lastResult ?? null;
  const overheatedNow =
    lastResult?.outcome === "blown" && snapshot != null && lastResult.roundId === snapshot.roundId;
  // The result card stays up until the player closes it (or bets again).
  // It is no longer tied to the crash hold, so it survives into the next round.
  const resultReady =
    snapshot != null &&
    lastResult != null &&
    firstRound != null &&
    lastResult.roundId >= firstRound &&
    (overheatedNow || lastResult.roundId < snapshot.roundId || snapshot.phase === "crashed");
  const showResult = Boolean(resultReady && lastResult && dismissedResultRound !== lastResult.roundId);
  const lockedIn = me?.status === "cashed" && me.cashoutAt != null && snapshot?.phase === "flying";
  const seatedThisRound = me?.status === "betting" || me?.status === "riding";
  const canBet = snapshot?.phase === "betting" && !seatedThisRound;
  const canRide = Boolean(snapshot?.phase === "flying" && me?.status === "riding");

  async function reconcileSeat() {
    const res = await fetch("/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ type: "wallet", room: roomId }),
    });
    const json = await res.json();
    if (json.wallet) applyActionPayload(json);
    else await join("demo", "you");
    return json;
  }

  async function act(type: string, extra: Record<string, unknown> = {}) {
    if (type === "boost" && cashRequested.current) return;
    if (type === "bet" && betInFlight.current) return;
    if (type === "bet") betInFlight.current = true;
    if (type === "cashout") setCashPending(true);
    setError(null);
    if (type === "bet" && lastResult) setDismissedResultRound(lastResult.roundId);
    const send = () =>
      fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type, room: roomId, ...extra }),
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
      const alreadySeated =
        res.status === 409 ||
        /already (placed a bet|in this round)/i.test(String(json.error || ""));
      if (!res.ok) {
        applyActionPayload(json);
        if (alreadySeated) {
          await reconcileSeat().catch(() => undefined);
          setError(null);
          return;
        }
        if (type === "boost" && cashRequested.current) return;
        setError(friendlyError(type, json.error));
        await reconcileSeat().catch(() => undefined);
        return;
      }
      applyActionPayload(json);
    } catch (error) {
      setError(friendlyError(type, error instanceof Error ? error.message : "", true));
      await reconcileSeat().catch(() => undefined);
    } finally {
      if (type === "bet") betInFlight.current = false;
      if (type === "cashout") setCashPending(false);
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
  const maxBet = wallet ? wallet.balance.toFixed(2) : "0.00";
  const nextRoundLabel =
    snapshot?.phase === "crashed"
      ? `Spectating — next round in ${(countdown / 1000).toFixed(1)}s`
      : snapshot?.phase === "betting"
        ? `Spectating — launch in ${(countdown / 1000).toFixed(1)}s`
        : "Spectating — next round after this flight";
  const jackpot = (snapshot?.carryoverJackpot ?? 0) > 0;

  function pulseHold(level: number) {
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
    navigator.vibrate(Math.max(8, Math.min(28, Math.round(8 + level / 6))));
  }

  function requestCashout() {
    const now = Date.now();
    if (now - cashSentAt.current < 350) return;
    cashSentAt.current = now;
    cashRequested.current = true;
    void act("cashout");
  }

  function releaseHold(canCash: boolean) {
    if (!holdArmed.current) return;
    holdArmed.current = false;
    setHolding(false);
    if (canCash) requestCashout();
  }

  async function enterRoom(nextRoom: string) {
    const normalized = normalizeRoomId(nextRoom);
    if (!normalized) {
      setError("Invalid room");
      return;
    }
    const previous = roomRef.current;
    setRoomsOpen(false);
    setError(null);
    roomRef.current = normalized;
    setRoomId(normalized);
    const url = new URL(window.location.href);
    if (normalized === PUBLIC_ROOM) url.searchParams.delete("room");
    else url.searchParams.set("room", normalized);
    window.history.replaceState({}, "", url);
    try {
      await join("demo", "you", normalized);
    } catch (error) {
      roomRef.current = previous;
      setRoomId(previous);
      const back = new URL(window.location.href);
      if (previous === PUBLIC_ROOM) back.searchParams.delete("room");
      else back.searchParams.set("room", previous);
      window.history.replaceState({}, "", back);
      setError(error instanceof Error ? error.message : "Could not join room");
    }
  }

  async function createRoom() {
    setError(null);
    try {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ type: "createRoom", room: roomId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create room");
      await enterRoom(String(json.roomId));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not create room");
    }
  }

  async function copyInvite() {
    const url = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 1600);
    } catch {
      setError(url);
    }
  }

  useEffect(() => {
    if (snapshot?.roundId == null) return;
    setFirstRound((value) => value ?? snapshot.roundId);
    if (seenRound.current != null && seenRound.current !== snapshot.roundId) {
      cashRequested.current = false;
      setCashPending(false);
      betInFlight.current = false;
      holdArmed.current = false;
      setHolding(false);
    }
    seenRound.current = snapshot.roundId;
    if (snapshot.phase === "betting") cashRequested.current = false;
    if (snapshot.phase === "flying" && me?.status === "riding" && lastResult) {
      setDismissedResultRound(lastResult.roundId);
    }
  }, [snapshot?.phase, snapshot?.roundId, me?.status, lastResult?.roundId]);

  // Every error becomes a readable toast above the action bar, then clears.
  useEffect(() => {
    if (!error) return;
    const id = window.setTimeout(() => setError(null), 3800);
    return () => window.clearTimeout(id);
  }, [error]);

  useEffect(() => {
    if (!holding || !holdToFly) return;
    const id = window.setInterval(() => pulseHold(heat), 420);
    return () => window.clearInterval(id);
  }, [holding, holdToFly, heat]);

  return (
    <div
      className="flex h-[100dvh] flex-col overflow-hidden text-[#E8EEF7]"
      style={{
        background: `radial-gradient(120% 80% at 50% -10%, ${theme.skyBottom}, #080B12 58%)`,
        ["--theme-accent" as string]: theme.accent,
        ["--theme-alt" as string]: theme.accentAlt,
      }}
    >
      <header className="h-[92px] shrink-0 overflow-hidden border-b border-white/[0.08] bg-[#080B12]/80 px-3 py-2 backdrop-blur-xl sm:h-[100px] sm:px-4">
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
            <div className="hidden shrink-0 sm:block">
              <div className="pill tabular text-[11px] font-semibold text-[#FFB020]">
                Jackpot +{(snapshot?.carryoverJackpot ?? 0).toFixed(2)}
              </div>
            </div>
          )}
          <div className="pill shrink-0 tabular text-[11px] font-semibold text-white/80">
            {snapshot?.survivorCount ?? 0} safe
            <span className="text-white/30">·</span>
            {snapshot?.riderCount ?? 0}/{snapshot?.lobbyCapacity ?? 100}
          </div>
          <button
            type="button"
            className="pill shrink-0 text-[11px] font-semibold text-white/70"
            onClick={() => setRoomsOpen(true)}
          >
            {roomId === PUBLIC_ROOM ? "Rooms" : roomId}
          </button>
          <button
            type="button"
            className="pill shrink-0 text-[11px] font-semibold text-white/70 lg:hidden"
            onClick={() => setLobbyOpen(true)}
          >
            Lobby
          </button>
          <div className="hidden shrink-0 md:block">
            <StatusBadge er={er} accent={theme.accent} />
          </div>
          <div className="hidden shrink-0 sm:block">
            <button
              type="button"
              className="pill text-[11px] font-semibold text-white/70"
              onClick={() => setProofOpen(true)}
            >
              Verify
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col gap-2 px-2 pb-2 pt-2 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-3 lg:px-4 lg:pb-4">
        <section className="glass-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-[22px]">
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 text-[11px] font-semibold text-white/55">
            <span className="tabular w-[72px] shrink-0">Round {snapshot?.roundId ?? "—"}</span>
            <span className="min-w-0 flex-1 truncate text-center text-white/70">
              {!snapshot
                ? "Syncing lobby"
                : snapshot.phase === "betting"
                  ? `Prepare · ${(countdown / 1000).toFixed(1)}s`
                  : snapshot.phase === "flying"
                    ? "Live flight"
                    : `${theme.crashHeadline} · ${(countdown / 1000).toFixed(1)}s`}
            </span>
            <span className="tabular w-[72px] shrink-0 text-right text-white/40">
              {snapshot?.riderCount ?? 0} riding
            </span>
          </div>
          <div className="relative min-h-0 flex-1">
            <GameCanvas snapshot={visibleSnapshot} selfId={me?.id ?? playerId} theme={theme} />
            {snapshot?.topWhale && (
              <div className="pointer-events-none absolute right-2 top-11 z-10">
                <div className="rounded-full border border-white/10 bg-black/45 px-2 py-0.5 text-[10px] font-semibold text-white/80 backdrop-blur-md">
                  🐋 Top Whale · {snapshot.topWhale.bet.toFixed(2)} SOL · {snapshot.topWhale.riding ? "IN" : "SET"}
                </div>
              </div>
            )}
            {snapshot?.shakeout && snapshot.phase === "flying" && (
              <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
                <div className="rounded-full border border-[#FF3B5C]/60 bg-[#2a0710]/75 px-3 py-1 text-[11px] font-bold tracking-[0.16em] text-[#FF8A9A] shadow-[0_0_24px_rgba(255,59,92,0.35)]">
                  SHAKEOUT!
                </div>
              </div>
            )}
            {snapshot?.whaleDump && snapshot.phase === "flying" && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
                <div className="rounded-full border border-[#FFB020]/50 bg-[#1a1204]/80 px-3 py-1 text-[11px] font-bold tracking-[0.08em] text-[#FFB020]">
                  🐋 WHALE DUMPED @ {snapshot.whaleDump.multiplier.toFixed(2)}x
                </div>
              </div>
            )}
            {jackpot && (snapshot?.phase === "betting" || snapshot?.phase === "flying") && !snapshot?.shakeout && (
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
            {lockedIn && me && !showResult && (
              <div className="pointer-events-none absolute inset-x-0 top-[38%] z-20 flex justify-center px-3">
                <div className="lock-pop rounded-2xl border-2 border-[#14F195] bg-[#04170f]/90 px-5 py-3 text-center shadow-[0_0_36px_rgba(20,241,149,0.45)] backdrop-blur-md">
                  <div className="text-[11px] font-bold tracking-[0.22em] text-[#7dffc8]">CASHED OUT · LOCKED IN</div>
                  <div className="mt-1 font-display tabular text-4xl font-bold leading-none text-[#14F195]">
                    {formatMult(me.cashoutAt ?? 1)}
                  </div>
                  <div className="mt-1.5 tabular text-[12px] font-semibold text-white/80">
                    Up to {me.payout.toFixed(2)} SOL · split with survivors at crash
                  </div>
                </div>
              </div>
            )}
            {error && (
              <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3">
                <div
                  role="alert"
                  className="max-w-[340px] rounded-2xl border border-[#FF3B5C]/70 bg-[#22060d]/95 px-4 py-2.5 text-center text-[13px] font-semibold leading-snug text-[#FFD2D9] shadow-[0_0_28px_rgba(255,59,92,0.4)]"
                >
                  {error}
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
          <div className="h-9 shrink-0">
            <HistoryStrip snapshot={snapshot} />
          </div>
        </section>

        <aside className="flex shrink-0 flex-col gap-2 lg:min-h-0">
          <div className="glass-panel flex h-[252px] shrink-0 flex-col overflow-hidden rounded-[22px] p-2.5 lg:h-auto lg:min-h-[252px] lg:p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-semibold text-white/55">
                {ridingBoost ? "Boost live" : flying ? "Riding" : "Ready"}
                <span className="mx-1.5 text-white/25">·</span>
                <span className="tabular inline-block w-[84px] text-white/80">Chart {formatMult(snapshot?.multiplier ?? 1)}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-pressed={holdToFly}
                  className="pill px-2 py-1 text-[10px] font-semibold text-white/70"
                  onClick={() => {
                    setHoldToFly((value) => {
                      const next = !value;
                      window.localStorage.setItem(HOLD_STORAGE_KEY, next ? "1" : "0");
                      if (!next) {
                        holdArmed.current = false;
                        setHolding(false);
                      }
                      return next;
                    });
                  }}
                >
                  Hold-to-Fly {holdToFly ? "on" : "off"}
                </button>
                <div className="hidden font-display tabular text-2xl font-bold leading-none lg:block" style={{ color: theme.accent }}>
                  {formatMult(personal)}
                </div>
              </div>
            </div>

            <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full ${heat > 70 ? "bg-[#FF3B5C]" : "bg-[#FFB020]"}`}
                style={{ width: `${Math.max(4, heat)}%` }}
              />
            </div>

            <div className="mt-2 h-[84px] shrink-0">
              {flying ? (
                <div className="flex h-full items-center justify-between rounded-2xl border border-white/[0.08] bg-black/25 px-3 text-[12px] font-semibold text-white/70">
                  <span>Stake</span>
                  <span className="tabular">{(me?.bet ?? 0).toFixed(2)} SOL</span>
                </div>
              ) : (
                <>
                  <div className="flex h-10 items-center rounded-2xl border border-white/[0.08] bg-black/25 px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                    <span className="mr-2 text-[11px] font-semibold text-white/40">Bet</span>
                    <input
                      value={bet}
                      onChange={(e) => setBet(e.target.value)}
                      inputMode="decimal"
                      className="tabular w-full bg-transparent text-base font-semibold outline-none"
                    />
                    <span className="text-[11px] font-semibold text-white/40">SOL</span>
                  </div>
                  <div className="mt-2 grid h-9 grid-cols-4 gap-1.5">
                    {QUICK_BETS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        data-active={bet === value}
                        onClick={() => setBet(value)}
                        className="chip tabular text-[12px] font-semibold"
                      >
                        {value}
                      </button>
                    ))}
                    <button
                      type="button"
                      data-active={bet === maxBet}
                      onClick={() => setBet(maxBet)}
                      className="chip text-[12px] font-semibold"
                    >
                      Max
                    </button>
                  </div>
                </>
              )}
            </div>

            {connected && wallet?.mode !== "wallet" && (
              <button
                onClick={() => startWallet().catch((e) => setError(String(e)))}
                className="chip mt-3 w-full py-2 text-[12px] font-semibold"
              >
                Play with connected wallet
              </button>
            )}

            <div className="mt-2 h-[52px] shrink-0">
              {flying && canRide ? (
                <div className="grid h-full grid-cols-[1fr_108px] gap-2">
                  <button
                    type="button"
                    data-action="cashout"
                    disabled={!canRide}
                    onClick={(event) => {
                      if (!holdToFly && event.detail === 0) requestCashout();
                    }}
                    onPointerDown={(event) => {
                      if (!canRide) return;
                      if (!holdToFly) {
                        requestCashout();
                        return;
                      }
                      event.preventDefault();
                      event.currentTarget.setPointerCapture(event.pointerId);
                      holdArmed.current = true;
                      setHolding(true);
                      pulseHold(heat);
                    }}
                    onPointerUp={() => releaseHold(canRide)}
                    onPointerCancel={() => releaseHold(canRide)}
                    onLostPointerCapture={() => releaseHold(canRide)}
                    className={`btn-cta btn-cash h-full touch-manipulation text-[13px] sm:text-[15px] ${holdToFly ? "touch-none select-none" : ""}`}
                  >
                    {holdToFly ? (
                      <span className="flex flex-col items-center leading-tight">
                        <span>HOLD TO FLY</span>
                        <span className="text-[10px] font-semibold tracking-[0.08em] opacity-80">
                          RELEASE TO EJECT · {formatMult(personal)}
                        </span>
                      </span>
                    ) : (
                      <>
                        {cashPending ? "Cashing out…" : "Cash out"}
                        <span className="tabular ml-1.5 inline-block w-[52px] text-[13px] font-semibold opacity-80">
                          {formatMult(personal)}
                        </span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    data-action="boost"
                    disabled={!canRide}
                    data-armed={ridingBoost}
                    onClick={() => act("boost")}
                    className="btn-boost flex h-full touch-manipulation flex-col items-center justify-center gap-0.5 text-[12px] font-bold"
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        ridingBoost ? "bg-[#1a1204] shadow-[0_0_8px_#1a1204]" : "bg-[#FFB020]/70"
                      }`}
                    />
                    {ridingBoost ? "Boost on" : "2x Boost"}
                  </button>
                </div>
              ) : lockedIn && me ? (
                <div
                  data-action="locked-in"
                  className="flex h-full w-full items-center justify-center gap-2 rounded-2xl border-2 border-[#14F195]/80 bg-[#14F195]/10 text-[14px] font-bold text-[#14F195]"
                >
                  <span aria-hidden>✓</span>
                  <span className="tabular">
                    Locked {formatMult(me.cashoutAt ?? 1)} · up to {me.payout.toFixed(2)} SOL
                  </span>
                </div>
              ) : flying || snapshot?.phase === "crashed" ? (
                <button
                  type="button"
                  data-action="spectate"
                  disabled
                  className="btn-cta h-full w-full text-[12px] font-semibold"
                >
                  {me?.status === "cashed"
                    ? `Locked ${me.cashoutAt?.toFixed(2) ?? ""}x`
                    : me?.status === "blown" || me?.status === "rugged"
                      ? me.label || "Round over"
                      : nextRoundLabel}
                </button>
              ) : seatedThisRound ? (
                <button
                  type="button"
                  data-action="locked"
                  disabled
                  className="btn-cta btn-bet h-full w-full text-[13px]"
                >
                  Bet locked — waiting for launch
                </button>
              ) : (
                <button
                  type="button"
                  data-action="bet"
                  disabled={!canBet}
                  onClick={() => act("bet", { amount: Number(bet) })}
                  className="btn-cta btn-bet h-full w-full text-[15px]"
                >
                  Place bet
                  <span className="tabular ml-1.5 text-[13px] font-semibold opacity-80">{bet} SOL</span>
                </button>
              )}
            </div>

            <p className="mt-2 h-4 shrink-0 truncate text-xs font-medium text-white/50">
              {cashPending ? "Sending cash-out…" : ""}
            </p>
            <p className="h-4 shrink-0 truncate text-xs font-medium text-[#7dffc8]">
              {me?.label && snapshot?.phase === "flying"
                ? me.cashoutAt
                  ? `Locked ${me.cashoutAt.toFixed(2)}x · ${me.label} · up to ${me.payout.toFixed(2)} SOL`
                  : me.label
                : ""}
            </p>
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

      {roomsOpen && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/55 p-3 sm:items-center sm:justify-center">
          <div className="glass-panel w-full max-w-sm rounded-[22px] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Squad rooms</h2>
              <button type="button" className="text-xs font-semibold text-white/60" onClick={() => setRoomsOpen(false)}>
                Close
              </button>
            </div>
            <p className="text-xs text-white/55">
              {roomId === PUBLIC_ROOM ? "Public lobby" : `Private room ${roomId}`}
            </p>
            <div className="mt-3 grid gap-2">
              <button type="button" className="chip py-2 text-[12px] font-semibold" onClick={() => void enterRoom(PUBLIC_ROOM)}>
                Stay in PUBLIC
              </button>
              <button type="button" className="btn-cta btn-bet py-2 text-[13px]" onClick={() => void createRoom()}>
                Create private squad
              </button>
              {roomId !== PUBLIC_ROOM && (
                <button type="button" className="chip py-2 text-[12px] font-semibold" onClick={() => void copyInvite()}>
                  {inviteCopied ? "Invite link copied" : "Copy invite link"}
                </button>
              )}
              <div className="flex gap-2">
                <input
                  value={roomCode}
                  onChange={(event) => setRoomCode(event.target.value.toUpperCase())}
                  placeholder="RUG-7K2M"
                  className="min-w-0 flex-1 rounded-2xl border border-white/[0.08] bg-black/25 px-3 py-2 text-sm font-semibold outline-none"
                />
                <button type="button" className="chip px-3 text-[12px] font-semibold" onClick={() => void enterRoom(roomCode)}>
                  Join
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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

function friendlyError(type: string, raw: unknown, network = false) {
  const message = String(raw || "");
  if (network || /failed to fetch|load failed|network/i.test(message)) {
    return type === "cashout"
      ? "Network hiccup — cash-out not confirmed. Check your status and tap again if still riding."
      : "Network hiccup — try again.";
  }
  if (type === "cashout") {
    if (/dev dumped|too late/i.test(message)) return "Too late — it rugged before your cash-out landed.";
    if (/overheat/i.test(message)) return "Overheated — the boost blew before your cash-out landed.";
    if (/nothing to cash out/i.test(message)) return "Nothing to cash out — you're not riding this flight.";
    if (/too many/i.test(message)) return "Slow down — too many cash-out taps.";
  }
  return message || "Action failed";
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
  const survived = result.outcome === "cashed";
  const won = survived && result.net >= 0;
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
      {survived ? (
        <>
          <div
            className={`mt-2 font-display text-3xl font-bold tracking-tight ${won ? "text-[#14F195]" : "text-[#FFB020]"}`}
          >
            {won ? "You won" : "Survived — outpaced"}
          </div>
          <div className={`mt-1 text-sm font-medium ${won ? "text-[#14F195]/80" : "text-[#FFB020]/85"}`}>
            Cashed out @ {result.multiplier.toFixed(2)}x
            {!won && " · later exits took more of the pot"}
          </div>
        </>
      ) : (
        <div className="mt-2 font-display text-3xl font-bold tracking-tight text-[#FF3B5C]">
          {result.outcome === "blown" ? "OVERHEATED!" : `Rugged @ ${result.multiplier.toFixed(2)}x`}
        </div>
      )}
      <div
        className={`mt-3 font-display tabular text-5xl font-bold leading-none ${
          won ? "text-[#14F195]" : survived ? "text-[#FFB020]" : "text-[#FF3B5C]"
        }`}
      >
        {net}
      </div>
      <div className="mt-4 flex items-center justify-center gap-6 text-sm font-medium text-white/80">
        <span className="tabular">Bet {result.bet.toFixed(2)} SOL</span>
        <span className="tabular">Payout {result.payout.toFixed(2)} SOL</span>
      </div>
      {survived && (
        <div className="mt-2 text-xs font-semibold tracking-[0.08em] text-white/55">
          Share {result.sharePct.toFixed(2)}% of the PvP pot
        </div>
      )}
      <p className="mt-3 text-[11px] font-medium tracking-[0.08em] text-white/45">{prep}</p>
      <button type="button" onClick={onClose} className="btn-cta btn-bet mt-4 w-full py-3 text-sm">
        Close · Play next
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
    <div className="pill shrink-0 text-[10px] font-semibold" style={{ color: accent }}>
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
