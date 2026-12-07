import { constants } from 'node:fs';
import { access, statfs } from 'node:fs/promises';

export interface DiskUsage {
  totalBytes: number;
  freeBytes: number;
  freePercent: number;
  usedPercent: number;
}

/** Free space as seen by an unprivileged process (bavail, not bfree). */
export async function getDiskUsage(dir: string): Promise<DiskUsage> {
  const s = await statfs(dir);
  const totalBytes = s.blocks * s.bsize;
  const freeBytes = s.bavail * s.bsize;
  const freePercent = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 0;
  return { totalBytes, freeBytes, freePercent, usedPercent: 100 - freePercent };
}

export async function assertDirWritable(dir: string): Promise<void> {
  await access(dir, constants.R_OK | constants.W_OK);
}
