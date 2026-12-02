import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class UpdateTaskPinDto {
  @ApiProperty()
  @IsBoolean()
  isPinned!: boolean;
}
