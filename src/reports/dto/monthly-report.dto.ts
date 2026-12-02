import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class MonthlyReportDto {
  @ApiPropertyOptional({ type: Number, minimum: 1300, maximum: 1600, description: 'Persian calendar year; defaults to current organization month' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1300) @Max(1600)
  year?: number;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 12 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12)
  month?: number;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional() @IsUUID()
  teamId?: string;
}
