import { Module } from '@nestjs/common';
import { PortalAccountController } from './portal-account.controller';
import { PortalRecoveryService } from './portal-recovery.service';
import { EmailModule } from '../email/email.module';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CustomerAccessModule } from '../customer-access/customer-access.module';
import { RefreshTokenService } from '../auth/refresh-token.service';
import { PortalAuthController } from './portal-auth.controller';
import { PortalAuthService } from './portal-auth.service';

@Module({
  imports: [EmailModule, CustomerAccessModule, JwtModule.registerAsync({ imports: [ConfigModule], inject: [ConfigService], useFactory: (config: ConfigService) => ({ secret: config.get<string>('JWT_SECRET') }) })],
  controllers: [PortalAuthController, PortalAccountController],
  providers: [PortalAuthService, RefreshTokenService, PortalRecoveryService],
  exports: [PortalAuthService, PortalRecoveryService],
})
export class PortalAuthModule {}
