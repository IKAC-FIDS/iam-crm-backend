import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserPayload } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { ConvertLeadBankDto, LeadBankAssignmentOptionsDto, LeadBankListDto, LeadBankLookupDto, LeadBankRevisionDto, SaveLeadBankDto, UpdateLeadBankDto } from './lead-bank.dto';
import { LeadBankService } from './lead-bank.service';

@Controller('lead-bank')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeadBankController {
  constructor(private service: LeadBankService) {}
  @Get() @Permissions('library:lead-bank:view')
  list(@Query() q: LeadBankListDto, @CurrentUser() user: CurrentUserPayload) { return this.service.list(q, user); }
  @Post('from-company/:id')
  @Permissions('company:view', 'library:lead-bank:view', 'library:lead-bank:manage')
  fromCompany(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: CurrentUserPayload) {
    return this.service.fromCompany(id, user);
  }
  @Get('industries') @Permissions('library:lead-bank:view')
  industries() { return this.service.industries(); }
  @Get('owners') @Permissions('library:lead-bank:view', 'library:lead-bank:convert')
  owners(@CurrentUser() user: CurrentUserPayload) { return this.service.owners(user); }
  @Get('assignment-teams') @Permissions('library:lead-bank:view', 'library:lead-bank:convert')
  assignmentTeams(@Query() q: LeadBankAssignmentOptionsDto, @CurrentUser() user: CurrentUserPayload) { return this.service.assignmentTeams(q, user); }
  @Get('assignment-owners') @Permissions('library:lead-bank:view', 'library:lead-bank:convert')
  assignmentOwners(@Query() q: LeadBankAssignmentOptionsDto, @CurrentUser() user: CurrentUserPayload) { return this.service.assignmentOwners(q, user); }
  @Post() @Permissions('library:lead-bank:view', 'library:lead-bank:manage')
  create(@Body() dto: SaveLeadBankDto, @CurrentUser() user: CurrentUserPayload) { return this.service.create(dto, user); }
  @Patch(':id') @Permissions('library:lead-bank:view', 'library:lead-bank:manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLeadBankDto, @CurrentUser() user: CurrentUserPayload) { return this.service.update(id, dto, user); }
  @Delete(':id') @Permissions('library:lead-bank:view', 'library:lead-bank:manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LeadBankRevisionDto, @CurrentUser() user: CurrentUserPayload) { return this.service.remove(id, dto.expectedRevision, user); }
  @Post(':id/lookup') @Permissions('library:lead-bank:view', 'library:lead-bank:convert')
  lookup(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LeadBankLookupDto, @CurrentUser() user: CurrentUserPayload) { return this.service.lookup(id, dto.nationalId, user); }
  @Post(':id/convert') @Permissions('library:lead-bank:view', 'library:lead-bank:convert')
  convert(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConvertLeadBankDto, @CurrentUser() user: CurrentUserPayload) { return this.service.convert(id, dto, user); }
}
