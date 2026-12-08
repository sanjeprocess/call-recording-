import { randomUUID } from 'node:crypto';
import type { DeviceKind } from '../../generated/prisma/enums.js';
import { writeAudit, type AuditContext } from '../../shared/audit.js';
import { hashToken, newRefreshToken } from '../../shared/auth/refreshTokens.js';
import { dummyVerify, hashPassword, verifyPassword } from '../../shared/auth/passwords.js';
import type { TokenService } from '../../shared/auth/jwt.js';
import {
  ACCESS_TOKEN_TTL_SEC,
  LOCKOUT_MINUTES,
  MAX_FAILED_LOGINS,
  REFRESH_TOKEN_TTL_DAYS,
} from '../../shared/constants.js';
import type { Db } from '../../shared/db.js';
import { Errors } from '../errors.js';

export interface LoginInput {
  email: string;
  password: string;
  deviceId: string;
  deviceModel: string;
}

export interface SignupInput extends LoginInput {
  name: string;
  phoneNumbers: string[];
}

export interface TokenPair {
  tokenType: 'Bearer';
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface LoginResult extends TokenPair {
  agent: { id: string; role: string; displayName: string };
  device: { id: string; status: string };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly now: () => Date = () => new Date(),
    /** REQUIRE_DEVICE_APPROVAL: new phones wait for an admin before they can upload. */
    private readonly requireDeviceApproval = false,
    /** ALLOW_SIGNUP: agents may create their own account from the app. */
    private readonly allowSignup = true,
  ) {}

  /**
   * Self sign-up from the app. Always creates an AGENT (never a supervisor or admin), audits
   * it, then signs in through the normal login path, so device approval still applies.
   */
  async signup(input: SignupInput, ctx: AuditContext): Promise<LoginResult> {
    if (!this.allowSignup) throw Errors.signupDisabled();
    const email = input.email.trim().toLowerCase();
    if (await this.db.agent.findUnique({ where: { email }, select: { id: true } })) {
      throw Errors.emailTaken();
    }
    let agent;
    try {
      agent = await this.db.agent.create({
        data: {
          email,
          displayName: input.name.trim(),
          passwordHash: await hashPassword(input.password),
          role: 'AGENT',
          phoneNumbers: input.phoneNumbers,
        },
      });
    } catch (err) {
      // Two sign-ups racing for the same email.
      if ((err as { code?: string }).code === 'P2002') throw Errors.emailTaken();
      throw err;
    }
    await writeAudit(this.db, {
      ...ctx,
      actorId: agent.id,
      action: 'ACCOUNT_CREATED',
      resourceId: agent.id,
      metadata: { phoneNumbers: input.phoneNumbers.length },
    });
    return this.login(
      { email, password: input.password, deviceId: input.deviceId, deviceModel: input.deviceModel },
      ctx,
      'MOBILE',
    );
  }

  async login(
    input: LoginInput,
    ctx: AuditContext,
    kind: DeviceKind = 'MOBILE',
  ): Promise<LoginResult> {
    const email = input.email.trim().toLowerCase();
    const agent = await this.db.agent.findUnique({ where: { email } });
    const now = this.now();

    if (!agent || !agent.isActive) {
      await dummyVerify(input.password);
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent?.id ?? null,
        action: 'LOGIN_FAILED',
        metadata: { reason: agent ? 'inactive' : 'unknown_user' },
      });
      throw Errors.invalidCredentials();
    }

    if (agent.lockedUntil && agent.lockedUntil > now) {
      // Never verify the password while locked; same response + timing as a wrong password.
      await dummyVerify(input.password);
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent.id,
        action: 'LOGIN_FAILED',
        metadata: { reason: 'locked' },
      });
      throw Errors.invalidCredentials();
    }

    if (!(await verifyPassword(agent.passwordHash, input.password))) {
      await this.recordFailure(agent.id, ctx);
      throw Errors.invalidCredentials();
    }

    if (agent.failedLoginCount !== 0 || agent.lockedUntil) {
      await this.db.agent.update({
        where: { id: agent.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    }

    if (kind === 'WEB' && agent.role === 'AGENT') {
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent.id,
        action: 'LOGIN_FAILED',
        metadata: { reason: 'web_login_not_allowed' },
      });
      throw Errors.forbidden();
    }

    let device = await this.db.device.findUnique({
      where: { agentId_deviceId: { agentId: agent.id, deviceId: input.deviceId } },
    });
    if (!device) {
      // Phones need admin approval only when REQUIRE_DEVICE_APPROVAL is on. Web sessions of
      // privileged users are always active. Either way: audited and revocable.
      device = await this.db.device.create({
        data: {
          agentId: agent.id,
          deviceId: input.deviceId,
          model: input.deviceModel,
          kind,
          status: kind === 'MOBILE' && this.requireDeviceApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
        },
      });
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent.id,
        action: 'DEVICE_REGISTERED',
        resourceId: device.id,
        metadata: { kind },
      });
    } else if (device.kind !== kind) {
      throw Errors.invalidCredentials();
    }

    if (device.status === 'REVOKED') {
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent.id,
        action: 'LOGIN_FAILED',
        resourceId: device.id,
        metadata: { reason: 'device_revoked' },
      });
      throw Errors.deviceRevoked();
    }
    if (device.status === 'PENDING_APPROVAL') {
      await writeAudit(this.db, {
        ...ctx,
        actorId: agent.id,
        action: 'LOGIN_FAILED',
        resourceId: device.id,
        metadata: { reason: 'device_pending' },
      });
      throw Errors.devicePending();
    }

    const pair = await this.issue(agent.id, device.id, randomUUID());
    await this.db.device.update({ where: { id: device.id }, data: { lastSeenAt: now } });
    await writeAudit(this.db, {
      ...ctx,
      actorId: agent.id,
      action: 'LOGIN_SUCCESS',
      resourceId: device.id,
      metadata: { kind },
    });

    return {
      ...pair,
      agent: { id: agent.id, role: agent.role, displayName: agent.displayName },
      device: { id: device.id, status: device.status },
    };
  }

  /**
   * Rotate a refresh token. Presenting an already-rotated or revoked token is
   * treated as theft: the whole session family is revoked.
   */
  async refresh(presented: string, ctx: AuditContext): Promise<TokenPair> {
    const now = this.now();
    const row = await this.db.refreshToken.findUnique({
      where: { tokenHash: hashToken(presented) },
      include: { device: { include: { agent: true } } },
    });
    if (!row) throw Errors.invalidRefreshToken();

    const agentId = row.device.agentId;
    // A revoked device always gets the wipe signal, whatever state its tokens are in.
    if (row.device.status === 'REVOKED') {
      await this.revokeFamily(row.familyId);
      throw Errors.deviceRevoked();
    }
    // Already rotated => someone is replaying an old token: treat as theft.
    if (row.replacedById) {
      await this.reuseDetected(row.familyId, agentId, ctx);
      throw Errors.invalidRefreshToken();
    }
    // Revoked by logout / family revocation: simply invalid, not a new theft signal.
    if (row.revokedAt || row.expiresAt <= now) throw Errors.invalidRefreshToken();

    if (row.device.status !== 'ACTIVE' || !row.device.agent.isActive) {
      await this.revokeFamily(row.familyId);
      throw Errors.invalidRefreshToken();
    }

    const newId = randomUUID();
    const refreshToken = newRefreshToken();
    const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_DAYS * DAY_MS);

    // Compare-and-swap: only one concurrent refresh can consume a token.
    const consumed = await this.db
      .$transaction(async (tx) => {
        await tx.refreshToken.create({
          data: {
            id: newId,
            familyId: row.familyId,
            tokenHash: hashToken(refreshToken),
            deviceId: row.deviceId,
            expiresAt,
          },
        });
        const res = await tx.refreshToken.updateMany({
          where: { id: row.id, revokedAt: null, replacedById: null },
          data: { revokedAt: now, replacedById: newId },
        });
        if (res.count !== 1) throw new ConcurrentRotation();
        return true;
      })
      .catch((err: unknown) => {
        if (err instanceof ConcurrentRotation) return false;
        throw err;
      });

    if (!consumed) {
      await this.reuseDetected(row.familyId, agentId, ctx);
      throw Errors.invalidRefreshToken();
    }

    return {
      tokenType: 'Bearer',
      accessToken: this.tokens.signAccess({
        agentId,
        deviceRowId: row.deviceId,
        familyId: row.familyId,
      }),
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SEC,
      refreshToken,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    };
  }

  async logout(agentId: string, familyId: string, ctx: AuditContext): Promise<void> {
    await this.revokeFamily(familyId);
    await writeAudit(this.db, { ...ctx, actorId: agentId, action: 'LOGOUT', resourceId: familyId });
  }

  private async issue(agentId: string, deviceRowId: string, familyId: string): Promise<TokenPair> {
    const refreshToken = newRefreshToken();
    const expiresAt = new Date(this.now().getTime() + REFRESH_TOKEN_TTL_DAYS * DAY_MS);
    await this.db.refreshToken.create({
      data: { familyId, tokenHash: hashToken(refreshToken), deviceId: deviceRowId, expiresAt },
    });
    return {
      tokenType: 'Bearer',
      accessToken: this.tokens.signAccess({ agentId, deviceRowId, familyId }),
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SEC,
      refreshToken,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    };
  }

  private async recordFailure(agentId: string, ctx: AuditContext): Promise<void> {
    const updated = await this.db.agent.update({
      where: { id: agentId },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    await writeAudit(this.db, {
      ...ctx,
      actorId: agentId,
      action: 'LOGIN_FAILED',
      metadata: { reason: 'bad_password' },
    });
    if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
      await this.db.agent.update({
        where: { id: agentId },
        data: {
          failedLoginCount: 0,
          lockedUntil: new Date(this.now().getTime() + LOCKOUT_MINUTES * 60_000),
        },
      });
      await writeAudit(this.db, { ...ctx, actorId: agentId, action: 'LOGIN_LOCKED' });
    }
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.db.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: this.now() },
    });
  }

  private async reuseDetected(familyId: string, agentId: string, ctx: AuditContext): Promise<void> {
    await this.revokeFamily(familyId);
    await writeAudit(this.db, {
      ...ctx,
      actorId: agentId,
      action: 'REFRESH_REUSE_DETECTED',
      resourceId: familyId,
    });
  }
}

class ConcurrentRotation extends Error {}
