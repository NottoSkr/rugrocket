export const PUBLIC_ROOM = "PUBLIC";
export const ROOM_ID_PATTERN = /^[A-Z0-9-]{3,16}$/;
export const MAX_PRIVATE_ROOMS = 20;
export const ROOM_IDLE_MS = 15 * 60_000;

export function normalizeRoomId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const roomId = raw.trim().toUpperCase();
  if (roomId === PUBLIC_ROOM) return PUBLIC_ROOM;
  if (!ROOM_ID_PATTERN.test(roomId)) return null;
  return roomId;
}
