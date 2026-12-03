import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class GeneratePortalRecoveryLinkDto {
  @ApiProperty({ minLength: 10, maxLength: 1000, description: 'Required administrative reason for obtaining a manual password recovery link.' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @Length(10, 1000)
  reason!: string;
}

export class PortalRecoveryLinkDto {
  @ApiProperty({ description: 'Sensitive bearer credential. Never persist or log. No email is sent.' }) recoveryUrl!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
}
