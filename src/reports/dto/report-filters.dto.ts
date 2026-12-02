import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Priority } from '@prisma/client';
import { IsArray, IsEnum, IsOptional, IsString, IsUUID, IsInt, Min, Max } from 'class-validator';
import { IsApiDateString } from '../../common/validators/api-date-string.validator';
import { OwnershipScope } from '../../common/dto/ownership-scope.dto';

const csv = ({ value }: { value: unknown }): string[] | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const values = (Array.isArray(value) ? value : String(value).split(','))
    .map((item) => String(item).trim())
    .filter(Boolean);
  return values.length ? values : undefined;
};

export class ReportFiltersDto {
  @ApiPropertyOptional({ type: Number, minimum: 1300, maximum: 1600 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1300) @Max(1600)
  year?: number;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 12 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12)
  month?: number;

  @IsOptional()
  @IsEnum(OwnershipScope)
  ownershipScope?: OwnershipScope;

  @IsOptional()
  @IsApiDateString()
  startDate?: string;

  @IsOptional()
  @IsApiDateString()
  endDate?: string;

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  userIds?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  ownerIds?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  companyIds?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  teams?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  stages?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsEnum(Priority, { each: true })
  priorities?: Priority[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  industries?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sources?: string[];

  @Transform(csv)
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  activityTypes?: string[];
}
