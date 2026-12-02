import { BadRequestException, Body, ConflictException, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { IsNumber, IsString, Min, MinLength } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { getCurrentOrganizationId } from '../common/tenant/tenant-scope.util';
import { lockBalance } from './inventory';

export class UpdateInventoryDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) available!: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) expectedAvailable!: number;
  @IsString() @MinLength(3) reason!: string;
}

@Controller('product-catalog')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class InventoryController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':id/inventory') @Permissions('product:view')
  async get(@Param('id') productId: string, @CurrentUser() user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user);
    const [balance, reserved, movements] = await Promise.all([
      this.prisma.inventoryBalance.findUnique({ where: { organizationId_productId: { organizationId, productId } } }),
      this.prisma.opportunityLineItem.aggregate({ where: { productId, stockDelivered: false,
        opportunity: { organizationId, stage: { OR: [{ terminalType: null }, { terminalType: { not: 'WON' } }] } } }, _sum: { stockDeducted: true } }),
      user.tenantContext?.permissions.includes('inventory:manage') ? this.prisma.inventoryMovement.findMany({ where: { organizationId, productId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50 }) : [],
    ]);
    return { available: balance?.available ?? new Prisma.Decimal(0), reserved: reserved._sum.stockDeducted ?? new Prisma.Decimal(0), movements };
  }

  @Patch(':id/inventory') @Permissions('inventory:manage')
  async update(@Param('id') productId: string, @Body() dto: UpdateInventoryDto, @CurrentUser() user: CurrentUserPayload) {
    const organizationId = getCurrentOrganizationId(user);
    if (!dto.reason.trim()) throw new BadRequestException('علت اصلاح موجودی الزامی است');
    return this.prisma.$transaction(async (tx) => {
      await tx.productCatalogItem.findUniqueOrThrow({ where: { id: productId } });
      const current = await lockBalance(tx, organizationId, productId);
      if (!current.available.eq(dto.expectedAvailable)) throw new ConflictException('موجودی تغییر کرده است؛ اطلاعات انبار را دوباره دریافت کنید');
      const delta = new Prisma.Decimal(dto.available).minus(current.available);
      const result = await tx.inventoryBalance.update({ where: { id: current.id }, data: { available: dto.available } });
      if (!delta.isZero()) await tx.inventoryMovement.create({ data: { organizationId, productId, actorId: user.userId, delta, reason: `MANUAL: ${dto.reason.trim()}` } });
      return result;
    });
  }
}
