import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { ACCESS_TOKEN_TTL_SEC, JWT_AUDIENCE } from '../constants.js';

export interface AccessClaims {
  agentId: string;
  deviceRowId: string;
  familyId: string;
}

const payloadSchema = z.object({
  sub: z.uuid(),
  did: z.uuid(),
  sid: z.uuid(),
  typ: z.literal('access'),
});

/** Load the RS256 signing key; the public key is derived from it. */
export function loadPrivateKey(file: string): KeyObject {
  return createPrivateKey(readFileSync(file));
}

export class TokenService {
  private readonly publicKey: KeyObject;
  private readonly kid: string;

  constructor(
    private readonly privateKey: KeyObject,
    private readonly issuer: string,
  ) {
    const details = privateKey.asymmetricKeyDetails;
    if (privateKey.asymmetricKeyType !== 'rsa' || (details?.modulusLength ?? 0) < 2048) {
      throw new Error('JWT signing key must be an RSA key of at least 2048 bits');
    }
    this.publicKey = createPublicKey(privateKey);
    const der = this.publicKey.export({ type: 'spki', format: 'der' });
    this.kid = createHash('sha256').update(der).digest('hex').slice(0, 16);
  }

  signAccess(c: AccessClaims): string {
    return jwt.sign({ did: c.deviceRowId, sid: c.familyId, typ: 'access' }, this.privateKey, {
      algorithm: 'RS256',
      expiresIn: ACCESS_TOKEN_TTL_SEC,
      issuer: this.issuer,
      audience: JWT_AUDIENCE,
      subject: c.agentId,
      keyid: this.kid,
      jwtid: randomUUID(),
    });
  }

  /** Returns null for any invalid, expired, mis-signed or malformed token. */
  verifyAccess(token: string): AccessClaims | null {
    try {
      const decoded = jwt.verify(token, this.publicKey, {
        algorithms: ['RS256'],
        issuer: this.issuer,
        audience: JWT_AUDIENCE,
        clockTolerance: 5,
      });
      const p = payloadSchema.safeParse(decoded);
      if (!p.success) return null;
      return { agentId: p.data.sub, deviceRowId: p.data.did, familyId: p.data.sid };
    } catch {
      return null;
    }
  }
}
