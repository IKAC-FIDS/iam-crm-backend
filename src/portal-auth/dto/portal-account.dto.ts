import { IsString, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { CustomerRole } from '@prisma/client';

export class PortalProfileDto {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() email!: string;
}
export class PortalAccountCompanyDto {
  @ApiProperty() membershipId!: string;
  @ApiProperty() organizationId!: string;
  @ApiProperty() companyId!: string;
  @ApiProperty() legalName!: string;
  @ApiProperty({ type: String, nullable: true }) brandName!: string | null;
  @ApiProperty({ enum: CustomerRole }) role!: CustomerRole;
}
export class PortalAccountDto {
  @ApiProperty({ type: PortalProfileDto }) user!: PortalProfileDto;
  @ApiProperty({ type: PortalAccountCompanyDto }) activeCompany!: PortalAccountCompanyDto;
  @ApiProperty() sessionId!: string;
}

export class ChangePortalPasswordDto {
  @ApiProperty() @IsString() @Length(1, 200) currentPassword!: string;
  @ApiProperty({ minLength: 8, maxLength: 72 }) @IsString() @Length(8, 72) newPassword!: string;
}
export class PortalSessionRevocationDto {
  @ApiProperty() revokedCurrentSession!: boolean;
}
export class PortalSessionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) userAgent!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) lastUsedAt!: Date;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
  @ApiProperty() current!: boolean;
}
