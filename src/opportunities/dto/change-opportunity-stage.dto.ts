import { IsBoolean, IsOptional, IsString, IsUUID } from 'class-validator';

export class ChangeOpportunityStageDto {
  @IsOptional() @IsBoolean() stockReturned?: boolean;
  @IsOptional() @IsBoolean() dropInsufficientReservations?: boolean;
  @IsOptional() @IsUUID() stageId?: string;
  @IsOptional() @IsString() stage?: string;

  @IsOptional()
  @IsString()
  note?: string;
}
