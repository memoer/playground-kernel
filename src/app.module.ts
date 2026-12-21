import { Module } from '@nestjs/common';
import { AdapterInboundServiceModule } from './adapter/inbound-service/adapter-inbound-service.module.js';
import { AdapterOutboundModule } from './adapter/outbound/adapter-outbound.module.js';
import { ApplicationModule } from './application/application.module.js';
import { SettingsModule } from './lib/settings.js';

@Module({
  imports: [SettingsModule, AdapterOutboundModule, ApplicationModule, AdapterInboundServiceModule],
})
export class AppModule {}
