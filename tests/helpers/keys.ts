import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { TokenService } from '../../src/shared/auth/jwt.js';

let cached: KeyObject | undefined;

/** Test-only RSA key, generated in memory per test run. */
export function testPrivateKey(): KeyObject {
  cached ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  return cached;
}

export const TEST_ISSUER = 'https://calls.example.test';

export function testTokens(): TokenService {
  return new TokenService(testPrivateKey(), TEST_ISSUER);
}
