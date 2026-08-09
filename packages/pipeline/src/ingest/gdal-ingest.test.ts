import { describe, expect, it } from 'vitest';
import { readHgtBigEndian } from './gdal-ingest.js';

describe('readHgtBigEndian', () => {
  it('reads SRTM big-endian int16 samples', () => {
    const buf = Buffer.alloc(8);
    buf.writeInt16BE(2361, 0);
    buf.writeInt16BE(-32768, 2);
    buf.writeInt16BE(4469, 4);
    buf.writeInt16BE(500, 6);

    const data = readHgtBigEndian(buf);
    expect(Array.from(data)).toEqual([2361, -32768, 4469, 500]);
  });

  it('does not misread as little-endian', () => {
    const buf = Buffer.alloc(2);
    buf.writeInt16BE(2361, 0);
    const le = new Int16Array(buf.buffer, buf.byteOffset, 1)[0];
    const be = readHgtBigEndian(buf)[0];
    expect(le).not.toBe(2361);
    expect(be).toBe(2361);
  });
});
