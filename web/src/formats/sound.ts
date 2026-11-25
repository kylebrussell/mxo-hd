import { Reader } from './bin';

/**
 * Sound resources: every .wav in the install is a RIFF/WAVE file (rezmap type class 0x15; packed in
 * sounds*.pkb / dialog*.pkb, or loose under resource/music and resource/sounds). Census of the install:
 * - 3,663 packed PCM: 3,399 mono 22,050 Hz 16-bit, 257 stereo 22,050 Hz, 6 mono 44,100 Hz, 1 stereo 44,144 Hz.
 * - 1,405 MPEG-1 Layer III inside WAVE (format tag 0x55, stereo 44,100 Hz): all 1,399 loose music files plus 6
 *   packed. They carry a `fact` chunk.
 * - No ADPCM (IMA 0x11 or MS 0x02) anywhere, so no ADPCM decoder is needed.
 * - Chunk orders seen: fmt+data (3,513), fmt+fact+data (1,553), and 2 files with a leading custom `wavh` chunk.
 *
 * WebAudio: Chromium/Firefox/Safari `decodeAudioData` all decode PCM WAV. For MP3-in-WAV the portable path is to
 * hand over the `data` chunk alone, which is a plain MPEG audio stream. `toPlayable` does both and also drops
 * non-standard chunks so stricter decoders see a canonical 44-byte header.
 */
export const WAVE_FORMAT = { PCM: 1, MS_ADPCM: 2, IEEE_FLOAT: 3, IMA_ADPCM: 0x11, MPEG: 0x50, MPEG_LAYER3: 0x55 } as const;

export interface WavInfo {
  formatTag: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  /** Absolute offset and size of the `data` chunk payload. */
  dataOffset: number;
  dataSize: number;
  /** Chunk ids in file order. */
  chunks: string[];
  /** Seconds, from data size and byte rate. */
  duration: number;
}

export function parseWav(bytes: Uint8Array): WavInfo {
  const r = new Reader(bytes);
  if (r.tag() !== 'RIFF') throw new Error('wav: no RIFF header');
  const riffSize = r.u32();
  if (r.tag() !== 'WAVE') throw new Error('wav: RIFF is not WAVE');
  const end = Math.min(bytes.length, 8 + riffSize);
  const chunks: string[] = [];
  let fmt: Omit<WavInfo, 'dataOffset' | 'dataSize' | 'chunks' | 'duration'> | undefined;
  let dataOffset = -1, dataSize = 0;
  while (r.pos + 8 <= end) {
    const id = r.tag();
    const size = r.u32();
    const at = r.pos;
    chunks.push(id);
    if (id === 'fmt ') {
      if (size < 16) throw new Error('wav: fmt chunk too short');
      fmt = { formatTag: r.u16(), channels: r.u16(), sampleRate: r.u32(), byteRate: r.u32(), blockAlign: r.u16(), bitsPerSample: r.u16() };
    } else if (id === 'data') {
      dataOffset = at;
      dataSize = size;
      break;
    }
    r.pos = at + size + (size & 1);
  }
  if (!fmt) throw new Error('wav: no fmt chunk');
  if (dataOffset < 0) throw new Error('wav: no data chunk');
  return { ...fmt, dataOffset, dataSize, chunks, duration: fmt.byteRate ? dataSize / fmt.byteRate : 0 };
}

export function codecName(tag: number): string {
  switch (tag) {
    case WAVE_FORMAT.PCM: return 'pcm';
    case WAVE_FORMAT.MS_ADPCM: return 'ms-adpcm';
    case WAVE_FORMAT.IEEE_FLOAT: return 'float';
    case WAVE_FORMAT.IMA_ADPCM: return 'ima-adpcm';
    case WAVE_FORMAT.MPEG: return 'mpeg';
    case WAVE_FORMAT.MPEG_LAYER3: return 'mp3';
    default: return `tag-0x${tag.toString(16)}`;
  }
}

/** A canonical 44-byte PCM WAV header followed by `pcm`. */
export function pcmWav(pcm: Uint8Array, channels: number, sampleRate: number, bitsPerSample: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const tag = (o: number, s: string) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  const blockAlign = channels * (bitsPerSample >> 3);
  tag(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true); v.setUint16(34, bitsPerSample, true);
  tag(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

export interface Playable {
  /** Bytes for `AudioContext.decodeAudioData`. */
  bytes: Uint8Array;
  mime: 'audio/wav' | 'audio/mpeg';
  info: WavInfo;
}

/**
 * Bytes that `decodeAudioData` accepts in every browser: PCM WAVs are returned as is when they are already
 * canonical (fmt then data), otherwise rewritten with a 44-byte header; MP3-in-WAV returns the MPEG stream.
 * Other codecs throw (none occur in the 7.6005 install).
 */
export function toPlayable(bytes: Uint8Array): Playable {
  const info = parseWav(bytes);
  const data = bytes.subarray(info.dataOffset, info.dataOffset + info.dataSize);
  if (info.formatTag === WAVE_FORMAT.PCM) {
    const canonical = info.chunks.length === 2 && info.chunks[0] === 'fmt ' && info.dataOffset === 44;
    return { bytes: canonical ? bytes : pcmWav(data, info.channels, info.sampleRate, info.bitsPerSample), mime: 'audio/wav', info };
  }
  if (info.formatTag === WAVE_FORMAT.MPEG_LAYER3 || info.formatTag === WAVE_FORMAT.MPEG) {
    return { bytes: data, mime: 'audio/mpeg', info };
  }
  throw new Error(`wav: codec ${codecName(info.formatTag)} is not supported`);
}
