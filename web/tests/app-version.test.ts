/** PARITY-GAPS #26 /version: client.dll 0x62371020 / 0x622a8c80 / 0x622a8db0 (src/ui/parity/app-version.ts). */
import { describe, expect, it } from 'vitest';
import { CLIENT_FILE_VERSION, appVersionText, versionLine, versionText } from '../src/ui/parity/app-version';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';

describe('/version', () => {
  it('formats the FileVersion as pcgetappversion does', () => {
    expect(appVersionText(CLIENT_FILE_VERSION.ms, CLIENT_FILE_VERSION.ls)).toBe('7.6005');
    expect(appVersionText(0x004c0000, 0x00000000)).toBe('7.6000');
  });
  it('round-trips through the parser and the printer, dropping trailing zeros after the dot', () => {
    expect(versionLine('7.6005')).toBe('7.6005');
    expect(versionLine('7.6000')).toBe('7.6');
    expect(versionLine('7.0')).toBe('7.0');
    expect(versionLine('7.')).toBe('7.0');
    expect(versionLine('300.1')).toBeNull();
    expect(versionLine('7.6a')).toBeNull();
  });
  it('prints "Version: 7.6005"', () => {
    expect(versionText()).toBe('Version: 7.6005');
    expect(versionText((id) => (id === 0x600000f3 ? 'Version: %s' : undefined))).toBe('Version: 7.6005');
    const said: string[] = [];
    runCommand('/version', { sys: (t: string) => said.push(t), str: () => undefined, afk: { on: false } } as unknown as CommandHost);
    expect(said).toEqual(['Version: 7.6005']);
  });
});
