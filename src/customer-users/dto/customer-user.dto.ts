import { CustomerMembershipStatus, CustomerRole } from '@prisma/client';
import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class SetCompanyPortalEnabledDto { @IsBoolean() enabled!: boolean; }
export class InviteCustomerDto { @IsEmail() email!: string; @IsEnum(CustomerRole) role!: CustomerRole; }
export class UpdateCustomerMembershipDto {
  @IsOptional() @IsEnum(CustomerRole) role?: CustomerRole;
  @IsOptional() @IsEnum(CustomerMembershipStatus) status?: CustomerMembershipStatus;
}
export class MembershipParamDto { @IsUUID() membershipId!: string; }
export class InvitationParamDto { @IsUUID() invitationId!: string; }
export class AdminRevokeCustomerMembershipDto {
  @ApiProperty({ minLength: 10, maxLength: 1000, description: 'Required reason for internal ADMIN revocation, including the final portal administrator.' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(10, 1000)
  reason!: string;
}
export class RecoveryCustomerAdminDto { @IsString() @IsEmail() email!: string; }
export class AdminActivateCustomerAccountDto {
  @ApiProperty({ minLength: 10, maxLength: 1000, description: 'Required administrative reason for reactivating a shared customer account.' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(10, 1000)
  reason!: string;
}
