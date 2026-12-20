import type { PrismaClient } from "../generated/prisma/client";
import { ApiError } from "./api-error";
import { hashPassword, verifyPassword } from "./auth-crypto";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class AccountSecurityService {
  constructor(
    private readonly db: PrismaClient,
    private readonly userId: string,
    private readonly sessionId: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Signs the account out everywhere except the device making the request. */
  async revokeOtherSessions() {
    const now = this.now();
    const result = await this.db.session.updateMany({
      where: { userId: this.userId, revokedAt: null, id: { not: this.sessionId } },
      data: { revokedAt: now },
    });
    return { revokedSessions: result.count };
  }

  /** Changes the password after checking the current one, then signs out every other device. */
  async changePassword(value: unknown) {
    const currentPassword = isRecord(value) && typeof value.currentPassword === "string" ? value.currentPassword : "";
    const newPassword = isRecord(value) && typeof value.newPassword === "string" ? value.newPassword : "";
    if (!currentPassword || currentPassword.length > 128 || newPassword.length < 8 || newPassword.length > 128) {
      throw new ApiError(422, "VALIDATION_FAILED", "Password must contain 8–128 characters.");
    }
    if (currentPassword === newPassword) {
      throw new ApiError(422, "VALIDATION_FAILED", "The new password must differ from the current one.");
    }
    const user = await this.db.user.findFirst({
      where: { id: this.userId, isActive: true }, select: { passwordHash: true },
    });
    if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
      // 403, not 401: the session itself is fine, so the client must not try to renew it.
      throw new ApiError(403, "WRONG_PASSWORD", "The current password is incorrect.");
    }
    const passwordHash = await hashPassword(newPassword);
    const now = this.now();
    const [, revoked] = await this.db.$transaction([
      this.db.user.update({ where: { id: this.userId }, data: { passwordHash } }),
      this.db.session.updateMany({
        where: { userId: this.userId, revokedAt: null, id: { not: this.sessionId } },
        data: { revokedAt: now },
      }),
    ]);
    return { passwordUpdated: true, revokedSessions: revoked.count };
  }
}
