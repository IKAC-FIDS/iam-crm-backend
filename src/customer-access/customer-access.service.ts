import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { CustomerMembershipStatus, Prisma, UserPrincipalType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export function portalMembershipEligibility(userId: string): Prisma.CustomerCompanyMembershipWhereInput {
  return { userId, status: CustomerMembershipStatus.ACTIVE, user: { isActive: true, principalType: UserPrincipalType.CUSTOMER }, company: { portalEnabled: true, archivedAt: null }, organization: { status: 'ACTIVE' } };
}
export async function resolvePortalMembership(db: Prisma.TransactionClient, userId: string, membershipId: string) {
  const membership = await db.customerCompanyMembership.findFirst({ where: { id: membershipId, ...portalMembershipEligibility(userId) }, include: { user: { select: { id: true, email: true, fullName: true } }, company: { select: { id: true, organizationId: true, legalName: true, brandName: true, portalEnabled: true } } } });
  if (!membership || membership.company.organizationId !== membership.organizationId || membership.company.id !== membership.companyId) throw new UnauthorizedException('Portal membership is not active');
  return membership;
}

@Injectable()
export class CustomerAccessService {
  constructor(private readonly prisma: PrismaService) {}

  eligibility(userId: string): Prisma.CustomerCompanyMembershipWhereInput {
    return portalMembershipEligibility(userId);
  }

  async eligibleMemberships(userId: string) {
    const rows = await this.prisma.customerCompanyMembership.findMany({ where: this.eligibility(userId), include: { company: true }, orderBy: { company: { legalName: 'asc' } } });
    return rows.filter(row => row.company.organizationId === row.organizationId && row.company.id === row.companyId);
  }

  async resolve(userId: string, membershipId: string, db: Prisma.TransactionClient = this.prisma) {
    return resolvePortalMembership(db, userId, membershipId);
  }

  async assertCompany(companyId: string, organizationId: string) {
    const company = await this.prisma.company.findFirst({
      where: { id: companyId, organizationId, archivedAt: null },
    });
    if (!company) throw new NotFoundException('Company not found');
    return company;
  }
}
