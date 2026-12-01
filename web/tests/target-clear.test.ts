import { describe, expect, it } from 'vitest';
import { TARGET_DONT_SHOW_WHEN_CLEAR, targetWindowShown } from '../src/ui/uia/target-clear';

describe('the target window with nothing targeted (client.dll TargetDontShowWhenClear)', () => {
  it('is hidden by default: the option registers with 1 (0x627db770)', () => {
    expect(TARGET_DONT_SHOW_WHEN_CLEAR).toBe(true);
    expect(targetWindowShown(false)).toBe(false);
    expect(targetWindowShown(true)).toBe(true);
  });

  it('stays with the option off (0x62236629 hides only when it is on)', () => {
    expect(targetWindowShown(false, false)).toBe(true);
  });
});
