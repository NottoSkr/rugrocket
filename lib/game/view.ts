import { findPlayerRoom } from "./engine";
import { playerForSession, readSessionToken } from "./session";
import type { GameSnapshot } from "./types";

export function withPlayer(snapshot: GameSnapshot, playerId: string | null): GameSnapshot {
  if (!playerId) return { ...snapshot, you: null };
  const seated = findPlayerRoom(playerId);
  if (!seated || seated.roomId !== snapshot.roomId) return { ...snapshot, you: null };
  return {
    ...snapshot,
    you: snapshot.players.find((player) => player.id === playerId) ?? null,
  };
}

export function withViewer(snapshot: GameSnapshot, request: Request): GameSnapshot {
  return withPlayer(snapshot, playerForSession(readSessionToken(request)));
}
