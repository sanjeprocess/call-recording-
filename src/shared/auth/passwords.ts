import { argon2id, hash, verify } from 'argon2';

// OWASP-recommended argon2id parameters (64 MiB, 3 passes).
const OPTIONS = { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burn the same CPU/memory as a real verification so unknown, inactive and
 * locked accounts are indistinguishable from wrong passwords by timing.
 */
export async function dummyVerify(password: string): Promise<false> {
  dummyHash ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(await dummyHash, password);
  return false;
}
