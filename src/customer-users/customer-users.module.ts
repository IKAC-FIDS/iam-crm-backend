import { Module } from '@nestjs/common';
import { PortalAuthModule } from '../portal-auth/portal-auth.module';
import { CustomerAccessModule } from '../customer-access/customer-access.module';
import { EmailModule } from '../email/email.module';
import { CustomerUsersService } from './customer-users.service';
import { InternalCustomerUsersController, PortalCustomerUsersController } from './customer-users.controller';

@Module({ imports: [PortalAuthModule, CustomerAccessModule, EmailModule], providers: [CustomerUsersService], controllers: [InternalCustomerUsersController, PortalCustomerUsersController], exports: [CustomerUsersService] })
export class CustomerUsersModule {}
