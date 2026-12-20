export const PUBLIC_ROOM = "PUBLIC";
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,24}$/;
export const MAX_PRIVATE_ROOMS = 20;
export const ROOM_IDLE_MS = 15 * 60_000;

export function normalizeRoomId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const roomId = raw.trim();
  if (roomId.toUpperCase() === PUBLIC_ROOM) return PUBLIC_ROOM;
  if (!ROOM_ID_PATTERN.test(roomId)) return null;
  return roomId;
}
