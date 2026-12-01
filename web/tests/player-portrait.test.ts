import { describe, expect, it } from 'vitest';
import { PORTRAIT, PORTRAIT_FPS, PORTRAIT_FRAME, PORTRAIT_WIDGET, PREVIEW_WIDGETS, portraitCamera, portraitViewport, frameModel } from '../src/game/character-preview';

describe("the player window's portrait (client.dll 0x620e8f60)", () => {
  it('draws in Player.uia Player_Image_Portrait, besides the Status and Inventory previews', () => {
    expect(PORTRAIT_WIDGET).toBe('Player_Image_Portrait');
    expect(PREVIEW_WIDGETS).not.toContain(PORTRAIT_WIDGET);
  });

  it('uses the stock camera: PlayerFaceCamY 72 and PlayerFaceCamZ -80 from the origin 95 above the feet, 20 degrees', () => {
    expect(PORTRAIT).toEqual({ camY: 72, camZ: -80, fovDeg: 20, originAboveFeet: 95 });
    expect(portraitCamera()).toEqual({ pos: [0, 167, -80], yaw: 0, pitch: 0 });
  });

  it('frames about a head: a 20 degree view 80 units away is 28 units tall', () => {
    const h = 2 * Math.abs(PORTRAIT.camZ) * Math.tan((PORTRAIT.fovDeg * Math.PI) / 360);
    expect(h).toBeGreaterThan(27);
    expect(h).toBeLessThan(29);
  });

  it('is much closer than the body framing of the windows, and draws slowly on its own', () => {
    const body = frameModel([-30, 0, -15], [30, 180, 15], 1);
    expect(Math.abs(body.pos[2])).toBeGreaterThan(Math.abs(portraitCamera().pos[2]) * 3);
    expect(PORTRAIT_FPS).toBeLessThanOrEqual(15);
  });

  it('clears to the stock background, D3D colour 0x00305090 = RGB (48, 80, 144), and draws the face 2 in from the edges', () => {
    expect(PORTRAIT_FRAME).toEqual({ background: [0x30, 0x50, 0x90], inset: 2, width: 37 });
    expect(portraitViewport(37, 36)).toEqual({ x: 2, y: 2, w: 33, h: 32 });
    expect(portraitViewport(74, 72)).toEqual({ x: 4, y: 4, w: 66, h: 64 });
    expect(portraitViewport(10, 10)).toEqual({ x: 1, y: 1, w: 8, h: 8 });
  });
});
