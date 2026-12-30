import { CollaborationChannelMemberRole, CollaborationChannelVisibility, CollaborationTopicCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';

export class CreateCollaborationTopicDto {
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsEnum(CollaborationTopicCategory) category!: CollaborationTopicCategory;
}

export class UpdateCollaborationTopicDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsEnum(CollaborationTopicCategory) category?: CollaborationTopicCategory;
}

export class CollaborationTopicsQueryDto {
  @IsOptional() @IsEnum(CollaborationTopicCategory) category?: CollaborationTopicCategory;
}

export class CollaborationAttentionQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit = 20;
  @IsOptional() @IsEnum(CollaborationTopicCategory) category?: CollaborationTopicCategory;
}

export class CreateCollaborationChannelDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsEnum(CollaborationChannelVisibility) visibility!: CollaborationChannelVisibility;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsUUID('4', { each: true }) initialMemberIds?: string[];
}

export class UpdateCollaborationChannelDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsEnum(CollaborationChannelVisibility) visibility?: CollaborationChannelVisibility;
  @IsOptional() @IsUUID() topicId?: string;
}

export class AddCollaborationChannelMemberDto {
  @IsUUID() userId!: string;
  @IsOptional() @IsEnum(CollaborationChannelMemberRole) role: CollaborationChannelMemberRole = CollaborationChannelMemberRole.MEMBER;
}

export class BulkAddCollaborationChannelMembersDto {
  @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsUUID('4', { each: true }) userIds!: string[];
  @IsOptional() @IsEnum(CollaborationChannelMemberRole) role: CollaborationChannelMemberRole = CollaborationChannelMemberRole.MEMBER;
}

export class UpdateCollaborationChannelMemberRoleDto {
  @IsEnum(CollaborationChannelMemberRole) role!: CollaborationChannelMemberRole;
}
