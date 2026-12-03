import { CustomerRole } from '@prisma/client';

export interface PortalPrincipal {
  sessionId?: string;
  userId: string;
  email: string;
  principalType: 'CUSTOMER';
  organizationId: string;
  companyId: string;
  membershipId: string;
  role: CustomerRole;
}
