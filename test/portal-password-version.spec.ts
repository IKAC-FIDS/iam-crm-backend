import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { PortalJwtStrategy } from '../src/customer-access/portal-jwt.strategy';

describe('portal access tokens after password recovery', () => {
  const member = { userId: 'u', id: 'm', organizationId: 'o', companyId: 'c', role: 'CUSTOMER_USER', user: { email: 'customer@example.com' } };
  const version = (value: string) => createHash('sha256').update(value).digest('hex');
  function fixture(hash = 'old-hash', active = true) {
    const strategy = new PortalJwtStrategy({ get: () => 'test-only-secret' } as never, { resolve: jest.fn().mockResolvedValue(member) } as never, { refreshSession: { findFirst: jest.fn().mockResolvedValue(active ? { id: 'rotating-row' } : null) }, user: { findUnique: jest.fn().mockResolvedValue({ passwordHash: hash }) } } as never);
    return strategy;
  }
  const payload = { sub: 'u', sid: 'stable-family', role: 'CUSTOMER_USER', email: 'customer@example.com', principalType: 'CUSTOMER', customerMembershipId: 'm' };
  it('accepts a token bound to the current password', async () => {
    await expect(fixture().validate({ ...payload, passwordVersion: version('old-hash') })).resolves.toMatchObject({ userId: 'u' });
  });
  it('rejects the old access token immediately after password change', async () => {
    await expect(fixture('new-hash').validate({ ...payload, passwordVersion: version('old-hash') })).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('requires pre-rollout tokens to refresh', async () => {
    await expect(fixture().validate(payload)).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('rejects access tokens after their logical session is revoked', async () => {
    await expect(fixture('old-hash', false).validate({ ...payload, passwordVersion: version('old-hash') })).rejects.toBeInstanceOf(UnauthorizedException);
  });
  it('rejects stale authorization roles even if the session has not expired', async () => {
    await expect(fixture().validate({ ...payload, role: 'CUSTOMER_ADMIN', passwordVersion: version('old-hash') })).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
