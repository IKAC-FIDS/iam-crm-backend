import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId, tenantScope } from '../common/tenant/tenant-scope.util';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ExecutionAccessService {
  constructor(private readonly prisma: PrismaService) {}

  has(user: CurrentUserPayload, permission: string) {
    tenantScope.require(user);
    return user.tenantContext!.permissions.includes(permission);
  }

  require(user: CurrentUserPayload, ...permissions: string[]) {
    if (!permissions.every(permission => this.has(user, permission))) {
      throw new ForbiddenException('شما دسترسی لازم برای این عملیات اجرایی را ندارید');
    }
  }

  async scope(user: CurrentUserPayload, db: Prisma.TransactionClient = this.prisma): Promise<Prisma.ExecutionCaseWhereInput> {
    this.require(user, 'execution-case:view');
    const organizationId = getCurrentOrganizationId(user);
    if (this.has(user, 'execution-case:view-organization')) return { organizationId };
    const own: Prisma.ExecutionCaseWhereInput[] = [{ ownerId: user.userId }, { createdById: user.userId }];
    // The membership team, not the legacy/global User.teamId, is authoritative.
    if (this.has(user, 'execution-case:view-team')) {
      const membership = await db.organizationMembership.findFirst({
        where: { id: user.tenantContext!.membershipId, userId: user.userId, organizationId, status: 'ACTIVE' },
        select: { teamId: true },
      });
      if (membership?.teamId) own.push({ teamId: membership.teamId });
    }
    return { organizationId, OR: own };
  }

  async readable(id: string, user: CurrentUserPayload, db: Prisma.TransactionClient = this.prisma) {
    const row = await db.executionCase.findFirst({ where: { AND: [{ id }, await this.scope(user, db)] } });
    if (!row) throw new NotFoundException('پرونده اجرایی پیدا نشد');
    return row;
  }

  async mutable(id: string, user: CurrentUserPayload, permission = 'execution-case:update', db: Prisma.TransactionClient = this.prisma) {
    this.require(user, permission);
    const row = await this.readable(id, user, db);
    if (row.status === 'COMPLETED' || row.status === 'CANCELLED') {
      throw new ForbiddenException('پرونده بسته‌شده قابل تغییر نیست');
    }
    return row;
  }
}
