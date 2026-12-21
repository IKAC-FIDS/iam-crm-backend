import { ApiProperty, ApiPropertyOptional, PartialType, OmitType } from '@nestjs/swagger';
import { ExecutionCaseStatus, ExecutionStageOutcome, Priority } from '@prisma/client';
import {
  IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength,
  Min, ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../common/pagination/pagination.dto';
import { IsApiDateString } from '../../common/validators/api-date-string.validator';

export class RevisionDto {
  @ApiProperty({ type: Number, minimum: 1, description: 'Current case revision, or current pipeline revision for configuration changes.' })
  @IsInt() @Min(1) expectedRevision!: number;
}

export class ExecutionListDto extends PaginationDto {
  @IsOptional() @IsString() @MaxLength(200) search?: string;
}

export class CreateExecutionPipelineDto {
  @ApiProperty({ pattern: '^[A-Za-z][A-Za-z0-9_-]{0,79}$' })
  @IsString() @Matches(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/) code!: string;
  @ApiProperty({ pattern: '\\S' })
  @IsString() @Matches(/\S/) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() defaultTeamId?: string | null;
}

export class UpdateExecutionPipelineDto extends PartialType(OmitType(CreateExecutionPipelineDto, ['code'] as const)) {
  @IsInt() @Min(1) expectedRevision!: number;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() isActive?: boolean;
}

export class CreateExecutionStageDto extends RevisionDto {
  @ApiProperty({ pattern: '^[A-Za-z][A-Za-z0-9_-]{0,79}$' })
  @IsString() @Matches(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/) code!: string;
  @ApiProperty({ pattern: '\\S' })
  @IsString() @Matches(/\S/) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional({ type: String, pattern: '^#[0-9a-fA-F]{6}$', nullable: true })
  @IsOptional() @IsString() @Matches(/^#[0-9a-fA-F]{6}$/) color?: string | null;
  @ValidateIf((_, v) => v !== undefined) @IsInt() @Min(0) sortOrder?: number;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() isInitial?: boolean;
  @ApiPropertyOptional({ enum: ExecutionStageOutcome, nullable: true })
  @IsOptional() @IsEnum(ExecutionStageOutcome) outcome?: ExecutionStageOutcome | null;
  @IsOptional() @IsInt() @Min(1) maxDurationDays?: number | null;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() requireChecklist?: boolean;
}

export class UpdateExecutionStageDto extends PartialType(OmitType(CreateExecutionStageDto, ['code', 'expectedRevision'] as const)) {
  @IsInt() @Min(1) expectedRevision!: number;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() isActive?: boolean;
}

export class SaveExecutionTransitionDto extends RevisionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID() fromStageId!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID() toStageId!: string;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() isActive?: boolean;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() requireNote?: boolean;
}

export class CreateExecutionCaseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID() opportunityId!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID() pipelineId!: string;
  @ApiProperty({ pattern: '\\S' })
  @IsString() @Matches(/\S/) @MaxLength(200) title!: string;
  @IsOptional() @IsString() @MaxLength(10000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(10000) scopeOfWork?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) location?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) customerContact?: string | null;
  @ApiPropertyOptional({ enum: Priority })
  @ValidateIf((_, v) => v !== undefined) @IsEnum(Priority) priority?: Priority;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() ownerId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() teamId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Gregorian YYYY-MM-DD or ISO 8601 date-time.' })
  @IsOptional() @IsApiDateString() plannedStartAt?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Gregorian YYYY-MM-DD or ISO 8601 date-time.' })
  @IsOptional() @IsApiDateString() dueAt?: string | null;
}

export class UpdateExecutionCaseDto extends PartialType(OmitType(CreateExecutionCaseDto, ['opportunityId', 'pipelineId', 'ownerId', 'teamId'] as const)) {
  @IsInt() @Min(1) expectedRevision!: number;
}

export class AssignExecutionCaseDto extends RevisionDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() ownerId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional() @IsUUID() teamId?: string | null;
}

export class TransitionExecutionCaseDto extends RevisionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID() toStageId!: string;
  @IsOptional() @IsString() @MaxLength(10000) note?: string;
  @IsOptional() @IsString() @MaxLength(10000) completionSummary?: string;
}

export class ExecutionCaseStatusDto extends RevisionDto {
  @ApiProperty({ enum: ['ACTIVE', 'ON_HOLD'], description: 'Close via a configured terminal stage, not this endpoint.' })
  @IsIn(['ACTIVE', 'ON_HOLD']) status!: ExecutionCaseStatus;
  @IsOptional() @IsString() @MaxLength(5000) reason?: string;
}

export class ExecutionCaseListDto extends ExecutionListDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() pipelineId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() stageId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() opportunityId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() companyId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() teamId?: string;
  @ApiPropertyOptional({ enum: ExecutionCaseStatus })
  @IsOptional() @IsEnum(ExecutionCaseStatus) status?: ExecutionCaseStatus;
}

export class CreateExecutionChecklistDto extends RevisionDto {
  @ApiProperty({ pattern: '\\S' })
  @IsString() @Matches(/\S/) @MaxLength(500) title!: string;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() isRequired?: boolean;
  @ValidateIf((_, v) => v !== undefined) @IsInt() @Min(0) sortOrder?: number;
}

export class CompleteExecutionChecklistDto extends RevisionDto {
  @IsBoolean() isCompleted!: boolean;
}

export class ExecutionNoteDto extends RevisionDto {
  @ApiProperty({ pattern: '\\S' })
  @IsString() @Matches(/\S/) @MaxLength(10000) note!: string;
}

export class LinkExecutionTaskDto extends RevisionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID() taskId!: string;
}

export class ExecutionAssignmentOptionsDto extends ExecutionListDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() teamId?: string;
}
