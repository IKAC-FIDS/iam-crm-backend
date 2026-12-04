import type { CustomerRequestPriority, Priority } from '@prisma/client';

export function requestCrmPriority(priority: CustomerRequestPriority): Priority {
  return ({ LOW: 'LOW', NORMAL: 'MEDIUM', HIGH: 'HIGH', URGENT: 'STRATEGIC' } as const)[priority];
}

export function requestCrmDescription(request: { title: string; trackingNumber: string | null; answers: unknown; formVersion?: { schema: unknown } | null }) {
  const lines = [`درخواست مشتری: ${request.title}`, `شماره پیگیری: ${request.trackingNumber ?? '—'}`];
  const schema = request.formVersion?.schema as { fields?: Array<{ key: string; label: string; type: string; options?: Array<{ value: string; label: string }> }> } | undefined;
  const answers = request.answers && typeof request.answers === 'object' && !Array.isArray(request.answers) ? request.answers as Record<string, unknown> : {};
  for (const field of schema?.fields ?? []) {
    if (['INFO', 'SECTION'].includes(field.type)) continue;
    const answer = answers[field.key];
    if (answer === undefined || answer === null || answer === '') continue;
    const label = (value: unknown) => typeof value === 'boolean' ? value ? 'بله' : 'خیر' : typeof value === 'string' || typeof value === 'number' ? field.options?.find(option => option.value === String(value))?.label ?? String(value) : '';
    lines.push(`${field.label}: ${Array.isArray(answer) ? answer.map(label).join('، ') : label(answer)}`);
  }
  return lines.join('\n').slice(0, 12000);
}
