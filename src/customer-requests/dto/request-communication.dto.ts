import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class RequestCommunicationPageDto {
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}
export class CreateRequestMessageDto {
  @ApiProperty({ maxLength: 10000 }) @IsString() @Length(1, 10000) body!: string;
  @ApiProperty() @IsUUID() clientRequestId!: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID('4', { each: true }) attachmentIds?: string[];
}
export class CreateInternalRequestMessageDto extends CreateRequestMessageDto {
  @ApiProperty({ enum: ['CUSTOMER_VISIBLE', 'INTERNAL_ONLY'] }) @IsIn(['CUSTOMER_VISIBLE', 'INTERNAL_ONLY']) visibility!: 'CUSTOMER_VISIBLE' | 'INTERNAL_ONLY';
}
export class RequestCommunicationActionDto extends CreateRequestMessageDto {
  @ApiProperty({ minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
}
export class ReadRequestMessagesDto {
  @ApiProperty({ description: 'Highest public message position actually displayed' }) @IsString() @Length(1, 24) position!: string;
}
export class RequestMessageFileDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() mimeType!: string;
  @ApiProperty() sizeBytes!: number;
}
export class RequestMessageDto {
  @ApiProperty() id!: string;
  @ApiProperty() position!: string;
  @ApiProperty() authorName!: string;
  @ApiProperty({ enum: ['CUSTOMER', 'INTERNAL'] }) principalType!: string;
  @ApiProperty({ enum: ['CUSTOMER_VISIBLE', 'INTERNAL_ONLY'] }) visibility!: string;
  @ApiProperty() kind!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: [RequestMessageFileDto] }) files!: RequestMessageFileDto[];
}
export class RequestCommunicationActionsDto {
  @ApiProperty() reply!: boolean;
  @ApiProperty() upload!: boolean;
  @ApiProperty() requestInformation!: boolean;
  @ApiProperty() resolve!: boolean;
  @ApiProperty() confirmResolution!: boolean;
  @ApiProperty() reopen!: boolean;
}
export class RequestMessagesMetaDto {
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() totalPages!: number;
}
export class RequestMessagesPageDto {
  @ApiProperty({ type: [RequestMessageDto] }) data!: RequestMessageDto[];
  @ApiProperty({ type: RequestMessagesMetaDto }) meta!: RequestMessagesMetaDto;
  @ApiProperty({ type: RequestCommunicationActionsDto }) allowedActions!: RequestCommunicationActionsDto;
  @ApiProperty() revision!: number;
  @ApiProperty() unreadCount!: number;
  @ApiProperty() lastReadPosition!: string;
}
export class RequestMessagesResponseDto {
  @ApiProperty() success!: boolean;
  @ApiProperty({ type: RequestMessagesPageDto }) data!: RequestMessagesPageDto;
}
