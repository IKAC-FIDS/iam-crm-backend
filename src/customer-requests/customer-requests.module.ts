import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { RequestMessageFilesService } from './request-message-files.service';
import { PortalRequestFilesController, InternalRequestFilesController } from './request-message-files.controller';
import { RequestCommunicationService } from './request-communication.service';
import { RequestCommunicationEventsService } from './request-communication-events.service';
import { PortalRequestCommunicationController, InternalRequestCommunicationController, PortalRequestNotificationsController } from './request-communication.controller';
import { EmailModule } from '../email/email.module';
import { CustomerAccessModule } from '../customer-access/customer-access.module';
import { NotificationCoreModule } from '../notification-core/notification-core.module';
import { CustomerRequestsService } from './customer-requests.service';
import { CustomerRequestOperationsService } from './customer-request-operations.service';
import { InternalRequestsController, InternalRequestTypesController, PortalRequestsController, PortalRequestTypesController } from './customer-requests.controller';
import { TasksModule } from '../tasks/tasks.module';
import { OpportunitiesModule } from '../opportunities/opportunities.module';
import { TechnicalCenterModule } from '../technical-center/technical-center.module';

@Module({ imports: [AttachmentsModule, EmailModule, CustomerAccessModule, NotificationCoreModule, TasksModule, OpportunitiesModule, TechnicalCenterModule], providers: [RequestMessageFilesService, RequestCommunicationService, RequestCommunicationEventsService, CustomerRequestsService, CustomerRequestOperationsService], controllers: [PortalRequestFilesController, InternalRequestFilesController, PortalRequestCommunicationController, InternalRequestCommunicationController, PortalRequestNotificationsController, InternalRequestTypesController, PortalRequestTypesController, PortalRequestsController, InternalRequestsController], exports: [CustomerRequestsService, CustomerRequestOperationsService] })
export class CustomerRequestsModule {}
