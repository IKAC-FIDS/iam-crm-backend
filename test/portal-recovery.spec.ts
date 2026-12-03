import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PortalRecoveryService } from '../src/portal-auth/portal-recovery.service';

function fixture() {
  const member = { id: 'm', companyId: 'c', organizationId: 'o', status: 'ACTIVE', user: { id: 'u', email: 'customer@example.com', passwordHash: 'old-password-hash', isActive: true, principalType: 'CUSTOMER' }, company: { portalEnabled: true, archivedAt: null } };
  const payload = { sub: 'u', membershipId: 'm', companyId: 'c', organizationId: 'o', version: createHash('sha256').update(member.user.passwordHash).digest('hex') };
  const tx = { $queryRaw: jest.fn().mockResolvedValue([]), customerCompanyMembership: { findFirst: jest.fn().mockResolvedValue(member) }, user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, refreshSession: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) } };
  const prisma = { customerCompanyMembership: tx.customerCompanyMembership, $transaction: jest.fn(async fn => fn(tx)) };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-token'), verifyAsync: jest.fn().mockResolvedValue(payload) };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PortalRecoveryService(prisma as never, jwt as never, { get: () => 'https://example.com' } as never, email as never, audit as never);
  return { member, payload, tx, prisma, jwt, email, audit, service };
}

describe('portal password recovery', () => {
  it('lets an internal ADMIN obtain a scoped recovery link without sending email', async () => {
    const f = fixture();
    const result = await f.service.generateLink('c', 'o', 'm', 'فراموشی رمز و نرسیدن ایمیل', { userId: 'admin', email: 'admin@example.com', role: 'ADMIN' });
    expect(result.recoveryUrl).toBe('https://example.com/portal/reset-password/signed-token');
    expect(f.email.send).not.toHaveBeenCalled();
    expect(f.prisma.customerCompanyMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'm', companyId: 'c', organizationId: 'o' } }));
    expect(f.audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'admin', action: 'customer.password_recovery_link_generated', metadata: expect.objectContaining({ reason: 'فراموشی رمز و نرسیدن ایمیل', emailRequested: false }) }));
    expect(JSON.stringify(f.audit.record.mock.calls)).not.toContain('signed-token');
  });
  it('rejects manual recovery by non-admins or without a meaningful reason', async () => {
    const f = fixture();
    await expect(f.service.generateLink('c', 'o', 'm', 'فراموشی رمز حساب', { userId: 'manager', email: 'm@example.com', role: 'MANAGER' })).rejects.toThrow('فقط ادمین داخلی');
    await expect(f.service.generateLink('c', 'o', 'm', '  ', { userId: 'admin', email: 'a@example.com', role: 'ADMIN' })).rejects.toThrow('دلیل بازیابی');
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('does not issue manual recovery for a revoked membership', async () => {
    const f = fixture(); f.member.status = 'REVOKED';
    await expect(f.service.generateLink('c', 'o', 'm', 'فراموشی رمز حساب', { userId: 'admin', email: 'a@example.com', role: 'ADMIN' })).rejects.toBeInstanceOf(ConflictException);
    expect(f.jwt.signAsync).not.toHaveBeenCalled();
  });
  it('scopes manager requests and emails only the stored user address', async () => {
    const f = fixture();
    await f.service.send('c', 'o', 'm', 'admin');
    expect(f.prisma.customerCompanyMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'm', companyId: 'c', organizationId: 'o' } }));
    expect(f.jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({ version: f.payload.version }), { audience: 'portal-password-recovery', expiresIn: '30m' });
    expect(f.email.send).toHaveBeenCalledWith('o', expect.objectContaining({ to: 'customer@example.com', text: expect.stringContaining('/portal/reset-password/signed-token') }));
  });
  it('rejects inactive memberships', async () => {
    const f = fixture(); f.member.status = 'SUSPENDED';
    await expect(f.service.send('c', 'o', 'm', 'admin')).rejects.toBeInstanceOf(ConflictException);
    expect(f.email.send).not.toHaveBeenCalled();
  });
  it('rejects expired or wrong-audience tokens before writing', async () => {
    const f = fixture(); f.jwt.verifyAsync.mockRejectedValue(new Error('expired'));
    await expect(f.service.reset('bad', 'newpassword123')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects links after a password change', async () => {
    const f = fixture(); f.member.user.passwordHash = 'changed';
    await expect(f.service.reset('token', 'newpassword123')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.tx.user.updateMany).not.toHaveBeenCalled();
  });
  it('uses compare-and-swap and revokes only portal refresh sessions', async () => {
    const f = fixture(); await f.service.reset('token', 'newpassword123');
    expect(f.tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ passwordHash: 'old-password-hash' }), data: { passwordHash: expect.not.stringMatching(/^newpassword123$/) } }));
    expect(f.tx.refreshSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u', audience: 'PORTAL', revokedAt: null } }));
    expect(f.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'customer.password_reset' }), f.tx);
  });
  it('rejects concurrent reuse and does not revoke sessions on failed claim', async () => {
    const f = fixture(); f.tx.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(f.service.reset('token', 'newpassword123')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.tx.refreshSession.updateMany).not.toHaveBeenCalled();
  });
});
