import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { synchronizeInventory } from '../src/product-catalog/inventory';

const decimal = (n: number) => new Prisma.Decimal(n);
const line = (id: string, quantity: number, deducted = 0, reserveStock = true, stockDelivered = false) => ({
  id, productId: 'product', quantity: decimal(quantity), stockDeducted: decimal(deducted), reserveStock, stockDelivered,
});
function fixture(lines: ReturnType<typeof line>[], available: number, terminalType = 'NONE', releaseStockReservations = false) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    opportunity: { findUniqueOrThrow: jest.fn().mockResolvedValue({ stage: { terminalType, releaseStockReservations }, archivedAt: null }) },
    opportunityLineItem: { findMany: jest.fn().mockResolvedValue(lines), update: jest.fn().mockResolvedValue({}) },
    inventoryBalance: { upsert: jest.fn().mockResolvedValue({}), findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'balance', available: decimal(available) }), update: jest.fn().mockResolvedValue({}) },
    inventoryMovement: { create: jest.fn().mockResolvedValue({}) },
    productCatalogItem: { findUniqueOrThrow: jest.fn().mockResolvedValue({ name: 'نمونه' }) },
  };
  const run = (before: ReturnType<typeof line>[] = [], options = {}) => synchronizeInventory(tx as unknown as Prisma.TransactionClient, 'opp', 'org', 'actor', before, options);
  return { tx, run };
}
describe('inventory reconciliation', () => {
  it('deducts requested reservation', async () => {
    const { tx, run } = fixture([line('a', 3)], 5);
    await run();
    expect(tx.inventoryBalance.update.mock.calls[0][0].data.available.increment.toString()).toBe('-3');
  });
  it('only deducts quantity difference', async () => {
    const { tx, run } = fixture([line('a', 5, 3)], 2);
    await run([line('a', 3, 3)]);
    expect(tx.inventoryBalance.update.mock.calls[0][0].data.available.increment.toString()).toBe('-2');
  });
  it('aggregates duplicate product rows before checking shortage', async () => {
    const { tx, run } = fixture([line('a', 3), line('b', 3)], 5);
    await expect(run()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.inventoryBalance.update).not.toHaveBeenCalled();
  });
  it('does not deduct unreserved items until won', async () => {
    const { tx, run } = fixture([line('a', 3, 0, false)], 0);
    await run();
    expect(tx.inventoryBalance.update).not.toHaveBeenCalled();
    await expect(fixture([line('a', 3, 0, false)], 0, 'WON').run()).rejects.toBeInstanceOf(ConflictException);
  });
  it.each(['LOST', 'ON_HOLD'])('releases actual deduction in %s without clearing selection', async (stage) => {
    const { tx, run } = fixture([line('a', 3, 3)], 0, stage, true);
    await run([line('a', 3, 3)]);
    expect(tx.inventoryBalance.update.mock.calls[0][0].data.available.increment.toString()).toBe('3');
    expect(tx.opportunityLineItem.update.mock.calls[0][0].data.reserveStock).toBeUndefined();
  });
  it('keeps follow-up hold reservations', async () => {
    const { tx, run } = fixture([line('a', 3, 3)], 0, 'ON_HOLD');
    await run([line('a', 3, 3)]);
    expect(tx.inventoryBalance.update).not.toHaveBeenCalled();
  });
  it('drops deficient reservation only on explicit request', async () => {
    const { tx, run } = fixture([line('a', 3)], 0);
    await run([], { dropInsufficientReservations: true });
    expect(tx.opportunityLineItem.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { reserveStock: false } });
  });
  it('never bypasses stock shortage for won', async () => {
    await expect(fixture([line('a', 3)], 0, 'WON').run([], { dropInsufficientReservations: true })).rejects.toBeInstanceOf(ConflictException);
  });
  it('retains delivered stock through lost and does not deduct twice on won', async () => {
    for (const stage of ['LOST', 'WON']) {
      const { tx, run } = fixture([line('a', 3, 3, true, true)], 0, stage);
      await run([line('a', 3, 3, true, true)]);
      expect(tx.inventoryBalance.update).not.toHaveBeenCalled();
    }
  });
  it('does not refund historical zero-deduction items', async () => {
    const { tx, run } = fixture([line('a', 3, 0, false)], 0, 'LOST');
    await run([line('a', 3, 0, false)]);
    expect(tx.inventoryBalance.update).not.toHaveBeenCalled();
  });
  it('refunds deleted reserved row', async () => {
    const { tx, run } = fixture([], 0);
    await run([line('a', 3, 3)]);
    expect(tx.inventoryBalance.update.mock.calls[0][0].data.available.increment.toString()).toBe('3');
  });
});
