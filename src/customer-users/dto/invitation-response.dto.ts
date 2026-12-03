import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CustomerRole } from '@prisma/client';

export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED' | 'SUPERSEDED';
export type EmailDispatchStatus = 'NOT_SENT' | 'SENT' | 'FAILED';

export class InvitationMetadataDto {
  @ApiProperty() id!: string;
  @ApiProperty() normalizedEmail!: string;
  @ApiProperty({ enum: CustomerRole }) role!: CustomerRole;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ enum: ['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED', 'SUPERSEDED'] }) status!: InvitationStatus;
  @ApiProperty({ enum: ['NOT_SENT', 'SENT', 'FAILED'] }) emailDispatchStatus!: EmailDispatchStatus;
  @ApiPropertyOptional({ nullable: true }) emailDispatchFailure!: string | null;
}

export class IssuedInvitationDto extends InvitationMetadataDto {
  @ApiProperty({ description: 'Sensitive bearer URL. Shown only on issuance; never persist or log. Responses are no-store.' }) invitationUrl!: string;
  @ApiProperty({ description: 'Compatibility alias for normalizedEmail' }) email!: string;
}
