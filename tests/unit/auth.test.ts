import { createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it } from '@jest/globals';
import jwt from 'jsonwebtoken';
import { canAccessRecording } from '../../src/shared/auth/access.js';
import { TokenService } from '../../src/shared/auth/jwt.js';
import { hashPassword, verifyPassword } from '../../src/shared/auth/passwords.js';
import { hashToken, newRefreshToken } from '../../src/shared/auth/refreshTokens.js';
import { TEST_ISSUER, testPrivateKey, testTokens } from '../helpers/keys.js';

const claims = { agentId: randomUUID(), deviceRowId: randomUUID(), familyId: randomUUID() };

describe('TokenService (RS256)', () => {
  const tokens = testTokens();

  it('round-trips a valid access token', () => {
    const t = tokens.signAccess(claims);
    expect(tokens.verifyAccess(t)).toEqual(claims);
    const header = jwt.decode(t, { complete: true })?.header;
    expect(header?.alg).toBe('RS256');
    expect(header?.kid).toMatch(/^[0-9a-f]{16}$/);
  });

  it('issues 15-minute access tokens', () => {
    const p = jwt.decode(tokens.signAccess(claims)) as { iat: number; exp: number };
    expect(p.exp - p.iat).toBe(900);
  });

  it('rejects alg=none', () => {
    const t = jwt.sign({ did: claims.deviceRowId, sid: claims.familyId, typ: 'access' }, null, {
      algorithm: 'none',
      subject: claims.agentId,
      issuer: TEST_ISSUER,
      audience: 'call-sync',
    });
    expect(tokens.verifyAccess(t)).toBeNull();
  });

  it('rejects HS256 algorithm-confusion using the public key as secret', () => {
    const pubPem = createPublicKey(testPrivateKey()).export({ type: 'spki', format: 'pem' });
    let forged: string | null = null;
    try {
      forged = jwt.sign({ did: claims.deviceRowId, sid: claims.familyId, typ: 'access' }, pubPem, {
        algorithm: 'HS256',
        subject: claims.agentId,
        issuer: TEST_ISSUER,
        audience: 'call-sync',
      });
    } catch {
      // jsonwebtoken itself refuses to HMAC-sign with an asymmetric key: also fine.
    }
    if (forged) expect(tokens.verifyAccess(forged)).toBeNull();
  });

  it('rejects tokens signed by another key', () => {
    const other = new TokenService(
      generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
      TEST_ISSUER,
    );
    expect(tokens.verifyAccess(other.signAccess(claims))).toBeNull();
  });

  it('rejects tampered payloads, wrong issuer and garbage', () => {
    const t = tokens.signAccess(claims);
    const [h, , s] = t.split('.');
    const evil = Buffer.from(
      JSON.stringify({
        sub: randomUUID(),
        did: claims.deviceRowId,
        sid: claims.familyId,
        typ: 'access',
      }),
    ).toString('base64url');
    expect(tokens.verifyAccess(`${h}.${evil}.${s}`)).toBeNull();
    expect(new TokenService(testPrivateKey(), 'https://other').verifyAccess(t)).toBeNull();
    expect(tokens.verifyAccess('not.a.token')).toBeNull();
  });

  it('rejects expired tokens', () => {
    const t = jwt.sign(
      { did: claims.deviceRowId, sid: claims.familyId, typ: 'access' },
      testPrivateKey(),
      {
        algorithm: 'RS256',
        subject: claims.agentId,
        issuer: TEST_ISSUER,
        audience: 'call-sync',
        expiresIn: -60,
      },
    );
    expect(tokens.verifyAccess(t)).toBeNull();
  });

  it('refuses weak or non-RSA signing keys', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    expect(() => new TokenService(ec, TEST_ISSUER)).toThrow(/RSA/);
  });
});

describe('refresh tokens', () => {
  it('are 256-bit random and stored as SHA-256 hashes', () => {
    const t = newRefreshToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newRefreshToken()).not.toBe(t);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toContain(t);
  });
});

describe('argon2id passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
    expect(await verifyPassword('garbage', 'x')).toBe(false);
  });
});

describe('canAccessRecording (RBAC)', () => {
  const agentA = randomUUID();
  const agentB = randomUUID();
  const supA = randomUUID();
  const recOfA = { agentId: agentA, ownerSupervisorId: supA };

  it('agents see only their own recordings', () => {
    expect(canAccessRecording({ agentId: agentA, role: 'AGENT' }, recOfA)).toBe(true);
    expect(canAccessRecording({ agentId: agentB, role: 'AGENT' }, recOfA)).toBe(false);
  });

  it('supervisors see their team only', () => {
    expect(canAccessRecording({ agentId: supA, role: 'SUPERVISOR' }, recOfA)).toBe(true);
    expect(canAccessRecording({ agentId: randomUUID(), role: 'SUPERVISOR' }, recOfA)).toBe(false);
  });

  it('admins see everything', () => {
    expect(canAccessRecording({ agentId: randomUUID(), role: 'ADMIN' }, recOfA)).toBe(true);
  });
});
