import type { Role } from '../../generated/prisma/enums.js';

export interface Actor {
  agentId: string;
  role: Role;
}

export interface RecordingOwnership {
  /** Agent who owns the recording. */
  agentId: string;
  /** That agent's supervisor (agents.supervisorId), if any. */
  ownerSupervisorId: string | null;
}

/**
 * RBAC for a single recording:
 *  - ADMIN: all recordings
 *  - SUPERVISOR: own recordings + recordings of agents they supervise
 *  - AGENT: own recordings only
 */
export function canAccessRecording(actor: Actor, rec: RecordingOwnership): boolean {
  switch (actor.role) {
    case 'ADMIN':
      return true;
    case 'SUPERVISOR':
      return rec.agentId === actor.agentId || rec.ownerSupervisorId === actor.agentId;
    case 'AGENT':
      return rec.agentId === actor.agentId;
    default:
      return false;
  }
}
