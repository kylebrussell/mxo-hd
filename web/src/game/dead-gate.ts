/**
 * [parity] PARITY-GAPS #37: a dead character takes no movement input until Reconstruct.
 *
 * client.dll's local player controller (the global at 0x629eca58) runs its movement once a frame in 0x62224650. When
 * the controlled character's IsDead byte (its attribute slot at +0x238) is set, the frame skips both movers (0x62224620
 * walking, 0x62223740 the +0x118 == 8 mode) and goes straight to 0x622249da, which throws away the frame's input
 * vector (+0x1c..+0x24) (the test at 0x62224ab7). The dive rolls (0x6221ecb0 and the three after it, record 39 00 nn)
 * refuse on the same byte in 0x6221ebd0 (0x6221ec69), silently. So the keys walk nothing, no position goes out and the
 * corpse stays put, where the web used to walk it and hds put each step back (ControlActions.CanMove is false while
 * dead), about ten times a second.
 *
 * Not ported: the admin freeze. 0x6221ebd0 and the other controller actions (Follow 0x6221dd60, 0x622205c0,
 * 0x62220810, 0x6221f360, the walker 0x62223740) also check +0x192, which 0x62223700 sets when a system line with string
 * id 0x3a000063 "You have been frozen by an Admin." arrives (0x6214c5a0's switch; 0x3a000064 releases it), and the
 * refusal prints 0x3a0000d5 "You are frozen by an admin.  You cannot move.". hds never sends 0x3a000063.
 */
export interface DeadGateSelf { isDead?: boolean }

/** True when the movement keys (and a jump) may move us: not while IsDead is set (0x62224ab7). */
export function canMoveSelf(self: DeadGateSelf | null | undefined): boolean {
  return !self?.isDead;
}
