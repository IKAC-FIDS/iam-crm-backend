import { Module } from '@nestjs/common';
import { CompaniesModule } from '../companies/companies.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { LeadBankController } from './lead-bank.controller';
import { LeadBankService } from './lead-bank.service';

@Module({ imports: [CompaniesModule, AuditLogModule], controllers: [LeadBankController], providers: [LeadBankService] })
export class LeadBankModule {}
