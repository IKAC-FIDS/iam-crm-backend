import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { normalizeCompanyNationalId } from '../companies/company-national-id.util';
import { OmitType } from '@nestjs/mapped-types';

export class LeadBankListDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @IsUUID() industryId?: string;
  @IsOptional() @IsIn(['READY', 'CONVERTED']) status: 'READY' | 'CONVERTED' = 'READY';
}

export class SaveLeadBankDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @IsNotEmpty() @MaxLength(300) legalName: string;
  @Transform(({ value }) => normalizeCompanyNationalId(value))
  @IsString() @IsNotEmpty({ message: 'شناسه ملی سرنخ الزامی است' })
  @Matches(/^\d{11}$/, { message: 'شناسه ملی باید ۱۱ رقم باشد' }) nationalId: string;
  @IsUUID() industryId: string;
}

export class UpdateLeadBankDto extends OmitType(SaveLeadBankDto, ['nationalId'] as const) {
  // Legacy imported leads may lack an ID; editing must not force a guessed ID.
  @IsOptional() @Transform(({ value }) => value === '' || value == null ? null : normalizeCompanyNationalId(value))
  @IsString() @Matches(/^\d{11}$/) nationalId?: string | null;
  @IsInt() @Min(1) expectedRevision: number;
}

export class LeadBankRevisionDto {
  @IsInt() @Min(1) expectedRevision: number;
}

export class ConvertLeadBankDto extends LeadBankRevisionDto {
  @Transform(({ value }) => normalizeCompanyNationalId(value))
  @IsString() @Matches(/^\d{11}$/) nationalId: string;
  @IsUUID() ownerId: string;
  @IsUUID() industryId: string;
  @IsOptional() @IsIn(['SELF', 'TEAM', 'ORGANIZATION']) assignmentScope?: 'SELF' | 'TEAM' | 'ORGANIZATION';
  @IsOptional() @IsUUID() teamId?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(300)
  acceptedRegistryLegalName?: string;
}

export class LeadBankLookupDto {
  @Transform(({ value }) => normalizeCompanyNationalId(value))
  @IsString() @Matches(/^\d{11}$/) nationalId: string;
}

export class LeadBankAssignmentOptionsDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @IsUUID() teamId?: string;
}
