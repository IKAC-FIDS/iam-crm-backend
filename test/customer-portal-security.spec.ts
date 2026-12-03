import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { AuthSessionAudience, CustomerMembershipStatus, CustomerRole, UserPrincipalType } from '@prisma/client';
import { CustomerAccessService } from '../src/customer-access/customer-access.service';
import { CustomerUsersService } from '../src/customer-users/customer-users.service';
import { RefreshTokenService } from '../src/auth/refresh-token.service';
import { createHash } from 'node:crypto';

describe('customer portal security boundary', () => {
  it('resolves only an active membership whose company portal is enabled', async () => {
    const prisma = { customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue({ id: 'm1', userId: 'u1', organizationId: 'o1', companyId: 'c1', role: CustomerRole.CUSTOMER_ADMIN, user: { email: 'customer@example.com' }, company: { id: 'c1', organizationId: 'o1', portalEnabled: true } }) } } as any;
    const service = new CustomerAccessService(prisma);
    await expect(service.resolve('u1', 'm1')).resolves.toMatchObject({ id: 'm1', companyId: 'c1' });
    expect(prisma.customerCompanyMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u1', id: 'm1', status: CustomerMembershipStatus.ACTIVE, company: { portalEnabled: true, archivedAt: null } }) }));
  });

  it('fails closed when an active portal membership is no longer authoritative', async () => {
    const service = new CustomerAccessService({ customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue(null) } } as any);
    await expect(service.resolve('u1', 'm1')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a portal refresh token in the internal audience', async () => {
    const token = 'opaque-token';
    const hash = createHash('sha256').update(token).digest('hex');
    const prisma = { refreshSession: { findUnique: jest.fn().mockResolvedValue({ id: 's1', userId: 'u1', refreshTokenHash: hash, audience: AuthSessionAudience.PORTAL, revokedAt: null, expiresAt: new Date(Date.now() + 60_000), user: { id: 'u1', isActive: true } }) } } as any;
    const service = new RefreshTokenService(prisma, { get: jest.fn() } as any);
    await expect(service.getActiveSession(token, AuthSessionAudience.INTERNAL)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('preserves the portal audience and membership context during rotation', async () => {
    const rows = new Map<string, any>();
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'u1', isActive: true, passwordHash: 'hash' }) },
      customerCompanyMembership: { findFirst: jest.fn(async ({ where }: any) => {
        const second = where.id === 'm2';
        return { id: where.id, userId: 'u1', organizationId: second ? 'o2' : 'o1', companyId: second ? 'c2' : 'c1', company: { id: second ? 'c2' : 'c1', organizationId: second ? 'o2' : 'o1' } };
      }) },
      refreshSession: {
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `s${rows.size + 1}`, revokedAt: null, ...data };
          rows.set(row.id, row);
          return row;
        }),
        findUnique: jest.fn(async ({ where }: any) => {
          const row = [...rows.values()].find(
            (item) => item.refreshTokenHash === where.refreshTokenHash,
          );
          return row
            ? {
                ...row,
                user: {
                  id: row.userId,
                  isActive: true,
                  passwordHash: 'hash',
                  principalType: UserPrincipalType.CUSTOMER,
                },
              }
            : null;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const row = rows.get(where.id);
          if (!row || row.revokedAt) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = rows.get(where.id);
          Object.assign(row, data);
          return row;
        }),
      },
    };
    prisma.$transaction = (work: (tx: any) => Promise<unknown>) => work(prisma);
    const service = new RefreshTokenService(prisma, {
      get: jest.fn((_key: string, fallback: string) => fallback),
    } as any);
    const initial = await service.createSession(
      'u1',
      undefined,
      undefined,
      {
        portal: true,
        activeOrganizationId: 'o1',
        activeCompanyId: 'c1',
        customerMembershipId: 'm1',
      },
      AuthSessionAudience.PORTAL,
      'hash',
    );

    const rotated = await service.rotateRefreshToken(
      initial.refreshToken,
      undefined,
      {
        portal: true,
        activeOrganizationId: 'o2',
        activeCompanyId: 'c2',
        customerMembershipId: 'm2',
      },
      AuthSessionAudience.PORTAL,
    );

    expect(rotated.tenantContext).toEqual({
      portal: true,
      activeOrganizationId: 'o2',
      activeCompanyId: 'c2',
      customerMembershipId: 'm2',
    });
    expect(rows.get(rotated.refreshSessionId)).toMatchObject({
      audience: AuthSessionAudience.PORTAL,
      activeCustomerMembershipId: 'm2',
    });
    expect(rotated.portalSessionId).toBe(initial.portalSessionId);
    await expect(
      service.getActiveSession(
        rotated.refreshToken,
        AuthSessionAudience.INTERNAL,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects invitations for an email owned by an internal principal', async () => {
    const prisma = { user: { findUnique: jest.fn().mockResolvedValue({ id: 'internal', principalType: UserPrincipalType.INTERNAL }) } } as any;
    const access = { assertCompany: jest.fn().mockResolvedValue({ id: 'c1', portalEnabled: true, legalName: 'Company' }) } as any;
    const service = new CustomerUsersService(prisma, access, {} as any, {} as any, {} as any);
    await expect(service.invite('c1', 'o1', 'Same@Example.com', CustomerRole.CUSTOMER_ADMIN, 'actor')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { normalizedEmail: 'same@example.com' } });
  });

  it.each([true, false])('keeps issued links available with confirmed SMTP dispatch=%s', async (sent) => {
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    const row = { id: 'invitation-1', companyId: 'company-1', organizationId: 'organization-1', normalizedEmail: 'customer@example.com', role: CustomerRole.CUSTOMER_ADMIN, expiresAt, createdAt: new Date(), acceptedAt: null, revokedAt: null, replacedByInvitationId: null, emailDispatchStatus: 'NOT_SENT', emailDispatchFailure: null };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      company: { findFirst: jest.fn().mockResolvedValue({ legalName: 'شرکت نمونه', brandName: null }) },
      customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue(null) },
      customerInvitation: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
        create: jest.fn().mockResolvedValue(row),
      },
    };
    const prisma = {
      customerInvitation: { update: jest.fn(async ({ data }: any) => ({ ...row, ...data })) },
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as any;
    const access = {
      assertCompany: jest.fn().mockResolvedValue({
        id: 'company-1',
        portalEnabled: true,
        legalName: 'شرکت نمونه',
        brandName: null,
      }),
    } as any;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as any;
    const email = { send: sent ? jest.fn().mockResolvedValue({ accepted: ['customer@example.com'] }) : jest.fn().mockRejectedValue(new Error('SMTP sensitive failure must not escape')) } as any;
    const config = {
      get: jest.fn((key: string, fallback: string) =>
        key === 'FRONTEND_URL' ? 'https://op.neshane.co/' : fallback,
      ),
    } as any;
    const service = new CustomerUsersService(prisma, access, audit, email, config);

    const issued = await service.invite(
      'company-1',
      'organization-1',
      'customer@example.com',
      CustomerRole.CUSTOMER_ADMIN,
      'actor-1',
    );

    expect(issued.emailDispatchStatus).toBe(sent ? 'SENT' : 'FAILED');
    expect(issued.invitationUrl).toMatch(/^https:\/\/op.neshane.co\/portal\/invitation\//);
    expect(JSON.stringify(issued)).not.toContain('SMTP sensitive failure');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(issued.invitationUrl);
    expect(tx.customerInvitation.create.mock.invocationCallOrder[0]).toBeLessThan(email.send.mock.invocationCallOrder[0]);

    expect(email.send).toHaveBeenCalledWith(
      'organization-1',
      expect.objectContaining({
        to: 'customer@example.com',
        text: expect.stringMatching(
          /^برای فعال‌سازی حساب پرتال از این پیوند استفاده کنید:\nhttps:\/\/op\.neshane\.co\/portal\/invitation\/[A-Za-z0-9_-]+\n/,
        ),
      }),
    );
  });

  it('prevents removing the final active customer admin', async () => {
    const membership = { id: 'm1', companyId: 'c1', organizationId: 'o1', userId: 'u1', role: CustomerRole.CUSTOMER_ADMIN, status: CustomerMembershipStatus.ACTIVE, activatedAt: new Date() };
    const tx = { $queryRaw: jest.fn(), customerCompanyMembership: { count: jest.fn().mockResolvedValue(0) } };
    const prisma = { customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue(membership) }, $transaction: jest.fn((fn: any) => fn(tx)) } as any;
    const service = new CustomerUsersService(prisma, {} as any, {} as any, {} as any, {} as any);
    await expect(service.updateMembership('c1', 'o1', 'm1', { role: CustomerRole.CUSTOMER_USER }, 'actor')).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows an internal administrator override with a required audited reason', async () => {
    const membership = { id: 'm1', companyId: 'c1', organizationId: 'o1', userId: 'u1', role: CustomerRole.CUSTOMER_ADMIN, status: CustomerMembershipStatus.ACTIVE, user: { normalizedEmail: 'customer@example.com', email: 'customer@example.com' } };
    const tx = { $queryRaw: jest.fn(), customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue(membership), update: jest.fn() }, refreshSession: { updateMany: jest.fn() }, customerInvitation: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
    const prisma = { $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) };
    const audit = { record: jest.fn() };
    const service = new CustomerUsersService(prisma as never, { assertCompany: jest.fn() } as never, audit as never, {} as never, {} as never);
    jest.spyOn(service, 'overview').mockResolvedValue({} as never);
    await service.adminRevokeMembership('c1', 'o1', 'm1', '  پایان همکاری مشتری  ', { userId: 'admin', email: 'admin@example.com', role: 'ADMIN' });
    expect(tx.customerCompanyMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'm1', companyId: 'c1', organizationId: 'o1' } }));
    expect(tx.customerCompanyMembership.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'REVOKED' }) }));
    expect(tx.refreshSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { activeCustomerMembershipId: 'm1', revokedAt: null } }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'admin', action: 'customer.membership_admin_revoked', metadata: expect.objectContaining({ reason: 'پایان همکاری مشتری' }) }), tx);
  });

  it('rejects override attempts without an internal ADMIN role or a meaningful reason', async () => {
    const service = new CustomerUsersService({} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.adminRevokeMembership('c1', 'o1', 'm1', 'پایان همکاری مشتری', { userId: 'manager', email: 'm@example.com', role: 'MANAGER' })).rejects.toThrow('فقط ادمین داخلی');
    await expect(service.adminRevokeMembership('c1', 'o1', 'm1', '   ', { userId: 'admin', email: 'a@example.com', role: 'ADMIN' })).rejects.toThrow('دلیل حذف عضویت');
  });

  it('reactivates only the scoped customer account and audits the required reason', async () => {
    const tx = { $queryRaw: jest.fn(), customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue({ userId: 'u1', user: { id: 'u1', isActive: false, principalType: UserPrincipalType.CUSTOMER } }) }, user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, refreshSession: { updateMany: jest.fn() } };
    const prisma = { $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) };
    const audit = { record: jest.fn() };
    const service = new CustomerUsersService(prisma as never, { assertCompany: jest.fn() } as never, audit as never, {} as never, {} as never);
    jest.spyOn(service, 'overview').mockResolvedValue({} as never);
    await service.activateCustomerAccount('c1', 'o1', 'm1', '  بررسی هویت و تأیید فعال‌سازی  ', { userId: 'admin', email: 'a@example.com', role: 'ADMIN' });
    expect(tx.customerCompanyMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'm1', companyId: 'c1', organizationId: 'o1', status: CustomerMembershipStatus.ACTIVE } }));
    expect(tx.user.updateMany).toHaveBeenCalledWith({ where: { id: 'u1', principalType: UserPrincipalType.CUSTOMER, isActive: false }, data: { isActive: true } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'customer.account_reactivated', actorId: 'admin', metadata: expect.objectContaining({ reason: 'بررسی هویت و تأیید فعال‌سازی', sharedAccount: true }) }), tx);
  });

  it('rejects customer account activation without internal ADMIN authority or a reason', async () => {
    const service = new CustomerUsersService({} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.activateCustomerAccount('c1', 'o1', 'm1', 'بررسی و تأیید فعال‌سازی', { userId: 'manager', email: 'm@example.com', role: 'MANAGER' })).rejects.toThrow('فقط ادمین داخلی');
    await expect(service.activateCustomerAccount('c1', 'o1', 'm1', ' ', { userId: 'admin', email: 'a@example.com', role: 'ADMIN' })).rejects.toThrow('دلیل فعال‌سازی');
  });
});
