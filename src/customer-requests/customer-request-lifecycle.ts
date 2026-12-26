import { BadRequestException } from '@nestjs/common';
import { CustomerRequestStatus, Prisma } from '@prisma/client';

export async function requestTransitions(db: Prisma.TransactionClient, row: {
  organizationId: string; executionPipelineId: string | null; executionStageId: string | null; status: CustomerRequestStatus;
}) {
  if (!row.executionPipelineId || !row.executionStageId || !['SUBMITTED', 'IN_PROGRESS'].includes(row.status)) return [];
  return db.executionTransition.findMany({
    where: {
      organizationId: row.organizationId, pipelineId: row.executionPipelineId, fromStageId: row.executionStageId,
      isActive: true, pipeline: { isActive: true }, fromStage: { isActive: true, outcome: null },
      toStage: { isActive: true },
    },
    select: { requireNote: true, toStage: { select: { id: true, name: true, outcome: true } } },
  });
}

export function destination(edges: Awaited<ReturnType<typeof requestTransitions>>, id: string, note?: string) {
  const edge = edges.find(item => item.toStage.id === id);
  if (!edge) throw new BadRequestException('مسیر انتقال مجاز نیست');
  if (edge.requireNote && !note?.trim()) throw new BadRequestException('توضیح انتقال الزامی است');
  return edge.toStage;
}

export function customerMayCancel(status: CustomerRequestStatus, ownsRequest: boolean, isAdmin: boolean) { return (status === 'DRAFT' || status === 'SUBMITTED') && (ownsRequest || isAdmin); }
