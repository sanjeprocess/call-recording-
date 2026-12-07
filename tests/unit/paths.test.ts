import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  UnsafePathError,
  chunkDir,
  chunkIndexFromName,
  chunkPath,
  keyFilePath,
  recordingRelPath,
  resolveRecordingPath,
  within,
} from '../../src/shared/storage/paths.js';

const root = path.resolve('/data/recordings');

describe('storage paths', () => {
  it('builds chunk and recording paths under DATA_DIR', () => {
    const id = randomUUID();
    const agent = randomUUID();
    expect(chunkDir(root, id)).toBe(path.join(root, 'tmp', id));
    expect(chunkPath(root, id, 7)).toBe(path.join(root, 'tmp', id, '7.part'));
    const rel = recordingRelPath(agent, new Date('2026-03-09T23:59:00Z'), id);
    expect(rel).toBe(`${agent}/2026/03/${id}.enc`);
    expect(resolveRecordingPath(root, rel)).toBe(path.join(root, agent, '2026', '03', `${id}.enc`));
  });

  it('lowercases uppercase UUIDs', () => {
    const id = randomUUID();
    expect(chunkDir(root, id.toUpperCase())).toBe(chunkDir(root, id));
  });

  it.each([
    '../etc',
    '..%2f..%2fetc',
    '%2e%2e',
    'not-a-uuid',
    '',
    `${randomUUID()}/..`,
    '/etc/passwd',
  ])('rejects non-UUID recording id %p', (bad) => {
    expect(() => chunkDir(root, bad)).toThrow();
  });

  it.each([-1, 40, 1.5, Number.NaN])('rejects chunk index %p', (i) => {
    expect(() => chunkPath(root, randomUUID(), i)).toThrow(UnsafePathError);
  });

  it.each([
    '../x.enc',
    `${randomUUID()}/2026/13/${randomUUID()}.enc`,
    `${randomUUID()}/2026/01/../../${randomUUID()}.enc`,
    `/${randomUUID()}/2026/01/${randomUUID()}.enc`,
    `${randomUUID()}\\2026\\01\\${randomUUID()}.enc`,
  ])('rejects stored path %p', (rel) => {
    expect(() => resolveRecordingPath(root, rel)).toThrow(UnsafePathError);
  });

  it('within() refuses to escape or to equal the root', () => {
    expect(() => within(root, '..', 'x')).toThrow(UnsafePathError);
    expect(() => within(root, '.')).toThrow(UnsafePathError);
    expect(() => within(root, '/etc')).toThrow(UnsafePathError);
  });

  it('parses chunk file names strictly', () => {
    expect(chunkIndexFromName('0.part')).toBe(0);
    expect(chunkIndexFromName('39.part')).toBe(39);
    expect(chunkIndexFromName('40.part')).toBeNull();
    expect(chunkIndexFromName('01.part')).toBeNull();
    expect(chunkIndexFromName('3.part.abc.tmp')).toBeNull();
  });

  it('validates master key ids', () => {
    expect(keyFilePath('/keys', 'k-2026')).toBe(path.resolve('/keys', 'k-2026.key'));
    expect(() => keyFilePath('/keys', '../k')).toThrow();
    expect(() => keyFilePath('/keys', 'K1')).toThrow();
  });
});
