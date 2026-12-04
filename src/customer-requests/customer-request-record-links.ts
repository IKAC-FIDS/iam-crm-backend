import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';

export async function customerRequestRecordLinks(db: Prisma.TransactionClient, user: CurrentUserPayload, target: { opportunityId: string } | { technicalDocumentId: string }) {
  if (!user.tenantContext?.permissions.includes('customer-request:view')) return [];
  const organizationId = getCurrentOrganizationId(user);
  const rows = await db.customerRequestCrmLink.findMany({
    where: { ...target, organizationId, unlinkedAt: null, request: { organizationId, status: { not: 'DRAFT' }, company: { organizationId, archivedAt: null } } },
    select: { id: true, request: { select: { id: true, title: true, trackingNumber: true, companyId: true, status: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return rows.map(link => ({ ...link.request, linkId: link.id }));
}
