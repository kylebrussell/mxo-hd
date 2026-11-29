/** WAV parsing on SYNTHETIC RIFF files built here; no game audio is read or embedded. */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { codecName, parseWav, pcmWav, toPlayable } from '../src/formats/sound';

function riff(chunks: [string, Uint8Array][]): Uint8Array {
  const body = new W().tag('WAVE');
  for (const [id, data] of chunks) { body.tag(id).u32(data.length).raw(data); if (data.length & 1) body.u8(0); }
  const b = body.bytes();
  return new W().tag('RIFF').u32(b.length).raw(b).bytes();
}
const fmt = (tag: number, ch: number, rate: number, bits: number, blockAlign: number, byteRate: number, extra?: Uint8Array) => {
  const w = new W().u16(tag).u16(ch).u32(rate).u32(byteRate).u16(blockAlign).u16(bits);
  if (extra) w.u16(extra.length).raw(extra);
  return w.bytes();
};

describe('wav', () => {
  const samples = new W(); for (let i = 0; i < 2205; i++) samples.i16(Math.round(Math.sin(i / 10) * 1000));
  const pcm = samples.bytes();

  it('parses a canonical PCM file and passes it through', () => {
    const file = riff([['fmt ', fmt(1, 1, 22050, 16, 2, 44100)], ['data', pcm]]);
    const w = parseWav(file);
    expect(w).toMatchObject({ formatTag: 1, channels: 1, sampleRate: 22050, bitsPerSample: 16, dataOffset: 44, dataSize: pcm.length });
    expect(w.duration).toBeCloseTo(0.1);
    const p = toPlayable(file);
    expect(p.mime).toBe('audio/wav');
    expect(p.bytes).toBe(file);
  });

  it('rewrites PCM with extra chunks to a 44-byte header', () => {
    const file = riff([['wavh', new Uint8Array(7)], ['fmt ', fmt(1, 2, 22050, 16, 4, 88200)], ['fact', new Uint8Array(4)], ['data', pcm]]);
    const w = parseWav(file);
    expect(w.chunks).toEqual(['wavh', 'fmt ', 'fact', 'data']);
    const p = toPlayable(file);
    expect(p.bytes.length).toBe(44 + pcm.length);
    expect(parseWav(p.bytes)).toMatchObject({ channels: 2, sampleRate: 22050, dataOffset: 44, chunks: ['fmt ', 'data'] });
    expect(p.bytes.subarray(44)).toEqual(pcm);
  });

  it('extracts the MPEG stream from MP3-in-WAV', () => {
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4, 5]);
    const file = riff([['fmt ', fmt(0x55, 2, 44100, 0, 1, 16000, new Uint8Array(12))], ['fact', new Uint8Array(4)], ['data', mp3]]);
    const p = toPlayable(file);
    expect(codecName(p.info.formatTag)).toBe('mp3');
    expect(p.mime).toBe('audio/mpeg');
    expect(p.bytes).toEqual(mp3);
  });

  it('reports the declared size when only the header was read', () => {
    const file = riff([['fmt ', fmt(1, 1, 22050, 16, 2, 44100)], ['data', pcm]]);
    const w = parseWav(file.subarray(0, 64));
    expect(w.dataSize).toBe(pcm.length);
    expect(w.duration).toBeCloseTo(0.1);
  });

  it('rejects unknown codecs and non-WAVE data', () => {
    expect(() => toPlayable(riff([['fmt ', fmt(0x11, 1, 22050, 4, 512, 11100)], ['data', pcm]]))).toThrow(/ima-adpcm/);
    expect(() => parseWav(new W().tag('RIFX').u32(4).tag('WAVE').bytes())).toThrow(/RIFF/);
    expect(() => parseWav(riff([['data', pcm]]))).toThrow(/fmt/);
  });

  it('builds canonical PCM headers', () => {
    const out = pcmWav(new Uint8Array(8), 1, 44100, 16);
    expect(parseWav(out)).toMatchObject({ byteRate: 88200, blockAlign: 2, dataSize: 8 });
  });
});
