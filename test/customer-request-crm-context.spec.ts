import { requestCrmDescription, requestCrmPriority } from '../src/customer-requests/customer-request-crm-context';

describe('customer request CRM context', () => {
  it('maps all request priorities to CRM priorities', () => {
    expect(['LOW', 'NORMAL', 'HIGH', 'URGENT'].map(value => requestCrmPriority(value as 'LOW'))).toEqual(['LOW', 'MEDIUM', 'HIGH', 'STRATEGIC']);
  });
  it('copies labeled form answers without unrelated or internal fields', () => {
    const description = requestCrmDescription({ title: 'درخواست نمونه', trackingNumber: 'CR-123', answers: { product: ['p1'], approved: false, extra: 'private' }, formVersion: { schema: { fields: [
      { key: 'product', type: 'MULTI_SELECT', label: 'محصول', options: [{ value: 'p1', label: 'محصول اول' }] },
      { key: 'approved', type: 'BOOLEAN', label: 'تأیید' },
    ] } } });
    expect(description).toContain('CR-123');
    expect(description).toContain('محصول: محصول اول');
    expect(description).toContain('تأیید: خیر');
    expect(description).not.toContain('private');
  });
});
