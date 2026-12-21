import { Module } from '@nestjs/common';
import { TasksModule } from '../tasks/tasks.module';
import { ExecutionAccessModule } from './execution-access.module';
import { ExecutionCasesService } from './execution-cases.service';
import { ExecutionPipelinesService } from './execution-pipelines.service';
import { ExecutionCasesController, ExecutionPipelinesController } from './execution.controller';

@Module({
  imports: [ExecutionAccessModule, TasksModule],
  providers: [ExecutionPipelinesService, ExecutionCasesService],
  controllers: [ExecutionPipelinesController, ExecutionCasesController],
})
export class ExecutionModule {}
