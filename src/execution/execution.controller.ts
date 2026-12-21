import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import {
  AssignExecutionCaseDto, CompleteExecutionChecklistDto, CreateExecutionCaseDto,
  CreateExecutionChecklistDto, CreateExecutionPipelineDto, CreateExecutionStageDto,
  ExecutionAssignmentOptionsDto, ExecutionCaseListDto, ExecutionCaseStatusDto,
  ExecutionListDto, ExecutionNoteDto, LinkExecutionTaskDto, SaveExecutionTransitionDto,
  TransitionExecutionCaseDto, UpdateExecutionCaseDto, UpdateExecutionPipelineDto, UpdateExecutionStageDto,
} from './dto/execution.dto';
import { ExecutionCasesService } from './execution-cases.service';
import { ExecutionPipelinesService } from './execution-pipelines.service';

@ApiBearerAuth()
@ApiTags('Execution pipelines')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('execution/pipelines')
export class ExecutionPipelinesController {
  constructor(private readonly service: ExecutionPipelinesService) {}

  @Get() @Permissions('execution-pipeline:view')
  list(@Query() q: ExecutionListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.list(q, u); }

  @Post() @Permissions('execution-pipeline:view', 'execution-pipeline:manage')
  create(@Body() dto: CreateExecutionPipelineDto, @CurrentUser() u: CurrentUserPayload) { return this.service.create(dto, u); }

  @Get(':id') @Permissions('execution-pipeline:view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: CurrentUserPayload) { return this.service.get(id, u); }

  @Patch(':id') @Permissions('execution-pipeline:view', 'execution-pipeline:manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExecutionPipelineDto, @CurrentUser() u: CurrentUserPayload) { return this.service.update(id, dto, u); }

  @Post(':id/stages') @Permissions('execution-pipeline:view', 'execution-pipeline:manage')
  stage(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateExecutionStageDto, @CurrentUser() u: CurrentUserPayload) { return this.service.createStage(id, dto, u); }

  @Patch(':id/stages/:stageId') @Permissions('execution-pipeline:view', 'execution-pipeline:manage')
  updateStage(@Param('id', ParseUUIDPipe) id: string, @Param('stageId', ParseUUIDPipe) stageId: string, @Body() dto: UpdateExecutionStageDto, @CurrentUser() u: CurrentUserPayload) { return this.service.updateStage(id, stageId, dto, u); }

  @Put(':id/transitions') @Permissions('execution-pipeline:view', 'execution-pipeline:manage')
  transition(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveExecutionTransitionDto, @CurrentUser() u: CurrentUserPayload) { return this.service.saveTransition(id, dto, u); }
}

@ApiBearerAuth()
@ApiTags('Execution cases')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('execution/cases')
export class ExecutionCasesController {
  constructor(private readonly service: ExecutionCasesService) {}

  @Get() @Permissions('execution-case:view')
  list(@Query() q: ExecutionCaseListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.list(q, u); }

  @Get('opportunity-options') @Permissions('execution-case:create', 'opportunity:view')
  opportunities(@Query() q: ExecutionListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.opportunityOptions(q, u); }

  @Get('team-options') @Permissions('execution-case:assign')
  teams(@Query() q: ExecutionListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.teamOptions(q, u); }

  @Get('owner-options') @Permissions('execution-case:assign')
  owners(@Query() q: ExecutionAssignmentOptionsDto, @CurrentUser() u: CurrentUserPayload) { return this.service.ownerOptions(q, u); }

  @Post() @Permissions('execution-case:view', 'execution-case:create', 'execution-pipeline:view', 'opportunity:view')
  create(@Body() dto: CreateExecutionCaseDto, @CurrentUser() u: CurrentUserPayload) { return this.service.create(dto, u); }

  @Get(':id') @Permissions('execution-case:view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: CurrentUserPayload) { return this.service.get(id, u); }

  @Patch(':id') @Permissions('execution-case:view', 'execution-case:update')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExecutionCaseDto, @CurrentUser() u: CurrentUserPayload) { return this.service.update(id, dto, u); }

  @Post(':id/assign') @Permissions('execution-case:view', 'execution-case:assign')
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignExecutionCaseDto, @CurrentUser() u: CurrentUserPayload) { return this.service.assign(id, dto, u); }

  @Post(':id/transition') @Permissions('execution-case:view', 'execution-case:change-stage')
  transition(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TransitionExecutionCaseDto, @CurrentUser() u: CurrentUserPayload) { return this.service.transition(id, dto, u); }

  @Post(':id/status') @Permissions('execution-case:view', 'execution-case:update')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExecutionCaseStatusDto, @CurrentUser() u: CurrentUserPayload) { return this.service.status(id, dto, u); }

  @Get(':id/history') @Permissions('execution-case:view')
  history(@Param('id', ParseUUIDPipe) id: string, @Query() q: ExecutionListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.histories(id, q, u); }

  @Post(':id/notes') @Permissions('execution-case:view', 'execution-case:update')
  note(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExecutionNoteDto, @CurrentUser() u: CurrentUserPayload) { return this.service.note(id, dto, u); }

  @Post(':id/checklist') @Permissions('execution-case:view', 'execution-case:update')
  checklist(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateExecutionChecklistDto, @CurrentUser() u: CurrentUserPayload) { return this.service.checklist(id, dto, u); }

  @Patch(':id/checklist/:itemId') @Permissions('execution-case:view', 'execution-case:update')
  complete(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: CompleteExecutionChecklistDto, @CurrentUser() u: CurrentUserPayload) { return this.service.completeChecklist(id, itemId, dto, u); }

  @Get(':id/tasks') @Permissions('execution-case:view', 'task:view')
  tasks(@Param('id', ParseUUIDPipe) id: string, @Query() q: ExecutionListDto, @CurrentUser() u: CurrentUserPayload) { return this.service.taskLinks(id, q, u); }

  @Post(':id/tasks') @Permissions('execution-case:view', 'execution-case:update', 'task:view')
  link(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkExecutionTaskDto, @CurrentUser() u: CurrentUserPayload) { return this.service.linkTask(id, dto, u); }
}
