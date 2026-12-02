import { IsBoolean, IsHexColor, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';

export const TERMINAL_TYPES = ['WON', 'LOST', 'ON_HOLD', 'NONE'] as const;

export class UpdateStageConfigDto {
  @IsOptional() @IsBoolean() releaseStockReservations?: boolean;
  @IsOptional() @IsString() @IsNotEmpty() label?: string;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsInt() @Min(1) maxDurationDays?: number | null;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsHexColor() color?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isTerminal?: boolean;
  @IsOptional() @IsIn(TERMINAL_TYPES) terminalType?: string | null;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}
