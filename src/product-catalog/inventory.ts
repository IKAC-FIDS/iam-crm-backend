import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
type Line = { id: string; productId: string | null; quantity: Prisma.Decimal; stockDeducted: Prisma.Decimal; stockDelivered: boolean; reserveStock: boolean };
export async function lockOpportunity(tx: Tx, id: string, organizationId: string) {
  await tx.$queryRaw`SELECT "id" FROM "opportunities" WHERE "id"=${id} AND "organizationId"=${organizationId} FOR UPDATE`;
  const opportunity = await tx.opportunity.findFirst({ where: { id, organizationId }, include: { stage: true } });
  if (!opportunity) throw new BadRequestException('فرصت در دسترس نیست');
  return opportunity;
}

export async function lockBalance(tx: Tx, organizationId: string, productId: string) {
  await tx.inventoryBalance.upsert({ where: { organizationId_productId: { organizationId, productId } },
    create: { organizationId, productId }, update: {} });
  await tx.$queryRaw`SELECT "id" FROM "inventory_balances" WHERE "organizationId"=${organizationId} AND "productId"=${productId} FOR UPDATE`;
  return (await tx.inventoryBalance.findUniqueOrThrow({ where: { organizationId_productId: { organizationId, productId } } }));
}

export async function synchronizeInventory(tx: Tx, opportunityId: string, organizationId: string, actorId: string,
  before: Line[], options: { dropInsufficientReservations?: boolean; canDropReservations?: boolean } = {}) {
  const opportunity = await tx.opportunity.findUniqueOrThrow({ where: { id: opportunityId }, include: { stage: true } });
  const after = await tx.opportunityLineItem.findMany({ where: { opportunityId } });
  const won = opportunity.stage.terminalType === 'WON';
  const released = opportunity.stage.terminalType === 'LOST' || opportunity.stage.releaseStockReservations || Boolean(opportunity.archivedAt);
  const desired = new Map(after.map((line) => [line.id,
    line.stockDelivered ? line.stockDeducted : (won || (!released && line.reserveStock)) ? line.quantity : new Prisma.Decimal(0)]));
  const productIds = [...new Set([...before, ...after].map((l) => l.productId).filter((id): id is string => Boolean(id)))].sort();
  const shortages: Array<{ productId: string; name: string; available: string; required: string }> = [];
  for (const productId of productIds) {
    const balance = await lockBalance(tx, organizationId, productId);
    const old = before.filter((l) => l.productId === productId).reduce((s, l) => s.plus(l.stockDeducted), new Prisma.Decimal(0));
    let needed = after.filter((l) => l.productId === productId).reduce((s, l) => s.plus(desired.get(l.id)!), new Prisma.Decimal(0));
    if (needed.gt(balance.available.plus(old))) {
      if (!won && options.dropInsufficientReservations) {
        for (const line of after.filter((l) => l.productId === productId && !l.stockDelivered)) {
          desired.set(line.id, new Prisma.Decimal(0));
          await tx.opportunityLineItem.update({ where: { id: line.id }, data: { reserveStock: false } });
        }
        needed = after.filter((l) => l.productId === productId).reduce((s, l) => s.plus(desired.get(l.id)!), new Prisma.Decimal(0));
      } else {
        const product = await tx.productCatalogItem.findUniqueOrThrow({ where: { id: productId }, select: { name: true } });
        shortages.push({ productId, name: product.name, available: balance.available.plus(old).toString(), required: needed.toString() });
        continue;
      }
    }
    const delta = old.minus(needed);
    if (!delta.isZero()) {
      await tx.inventoryBalance.update({ where: { id: balance.id }, data: { available: { increment: delta } } });
      await tx.inventoryMovement.create({ data: { organizationId, productId, opportunityId, actorId, delta, reason: won ? 'SALE' : released ? 'RELEASE' : 'RESERVATION_CHANGE' } });
    }
  }
  if (shortages.length) throw new ConflictException({ code: 'INSUFFICIENT_STOCK',
    details: { canDropReservations: !won && Boolean(options.canDropReservations), shortages },
    message: shortages.map((s) => `موجودی «${s.name}» ${s.available} است؛ تعداد مورد نیاز ${s.required}`).join('؛ '), shortages });
  for (const line of after) {
    if (!line.productId && desired.get(line.id)!.gt(0)) throw new BadRequestException('برای رزرو یا فروش، محصول کتابخانه را برای همه اقلام انتخاب کنید');
    await tx.opportunityLineItem.update({ where: { id: line.id }, data: { stockDeducted: desired.get(line.id) } });
  }
}
