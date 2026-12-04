import type { CustomerRequestStatus } from '@prisma/client';

export const CUSTOMER_MESSAGE_VISIBILITY = 'CUSTOMER_VISIBLE';
export const INTERNAL_MESSAGE_VISIBILITY = 'INTERNAL_ONLY';
export function communicationOpen(status: CustomerRequestStatus) {
  return ['SUBMITTED', 'UNDER_REVIEW', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED'].includes(status);
}
export function mayCustomerReply(status: CustomerRequestStatus, creatorMembershipId: string, membershipId: string, role: string) {
  return communicationOpen(status) && (creatorMembershipId === membershipId || role === 'CUSTOMER_ADMIN');
}
export function portalMessagePredicate() { return { visibility: CUSTOMER_MESSAGE_VISIBILITY }; }
export function mayDownloadRequestFile(requestId: string, portal: boolean, message: { requestId: string; visibility: string } | null) {
  return Boolean(message && message.requestId === requestId && (!portal || message.visibility === CUSTOMER_MESSAGE_VISIBILITY));
}
