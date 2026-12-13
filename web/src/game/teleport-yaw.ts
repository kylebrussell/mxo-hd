/**
 * The heading of a server teleport or position handoff. The own-view teleport (`02 00 01 1c <id> <sector> <region> <polygon> <yaw> <x y z>
 * <time>`, PacketsUtils.createTeleportPacket: flags 0x10 place, 0x04 yaw, 0x08 position) carries a yaw byte in the
 * self-view mapping (docs/STAGE2.md: 0 = +Z, 256 steps a turn, increasing towards +X; 0x00 north, 0x40 east). ?tp with
 * a yaw sets it; the server's other teleports echo the yaw it last stored from us.
 *
 * The client turns the character and the camera to it. A yaw equal to the last one we sent is only that echo: turning
 * to it would undo any turning in place since (which sends no position), so it is left alone.
 */
import { byteToYaw } from '../net/protocol';

export interface OwnState { flags: number; yaw?: number; pos?: [number, number, number] }

/** The camera / character yaw (radians) a positional own-view update asks for, or null to keep ours. */
export function teleportYaw(s: OwnState | undefined, lastSentYawByte: number | null,
  framedSpawn?: [number, number, number] | null): number | null {
  if (!s || s.yaw === undefined || !s.pos) return null;
  // A teleport (0x1c: place, yaw, position) or the position handoff after a fight (exactly 0x0c, CombatPackets.
  // BuildSelfPositionHandoff). Other own-view updates (stance, actions, jump replies) don't turn us.
  if ((s.flags & 0x1c) !== 0x1c && s.flags !== 0x0c) return null;
  // Before the first move the server repeats the spawn position and its stored heading.
  // Preserve the starting camera across duplicate confirmations, including a 1-unit floor snap.
  if (lastSentYawByte === null && framedSpawn && s.flags === 0x1c &&
    Math.hypot(s.pos[0] - framedSpawn[0], s.pos[1] - framedSpawn[1], s.pos[2] - framedSpawn[2]) < 2) return null;
  if (lastSentYawByte !== null && (s.yaw & 0xff) === (lastSentYawByte & 0xff)) return null;
  return byteToYaw(s.yaw & 0xff);
}
