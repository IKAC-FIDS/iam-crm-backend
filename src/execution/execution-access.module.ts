import { Module } from '@nestjs/common';
import { ExecutionAccessService } from './execution-access.service';

@Module({
  providers: [ExecutionAccessService],
  exports: [ExecutionAccessService],
})
export class ExecutionAccessModule {}
