import { Controller, Get, Header, Inject, NotFoundException, Param, StreamableFile, UseGuards } from '@nestjs/common';
import { GET_IMAGE, type GetImage } from '@/application/port/inbound/get-image.port.js';
import type { UserRecord } from '@/application/port/outbound/user.port.js';
import { AccessKeyGuard } from '../shared/access-key.guard.js';
import { CurrentUser } from '../shared/current-user.decorator.js';
import { UuidParamPipe } from '../shared/uuid-param.pipe.js';

@Controller('conversations/:id/images/:imageId')
@UseGuards(AccessKeyGuard)
export class GetImageController {
  public constructor(@Inject(GET_IMAGE) private readonly getImage: GetImage) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  public async handle(
    @CurrentUser() user: UserRecord,
    @Param('id', UuidParamPipe) id: string,
    @Param('imageId', UuidParamPipe) imageId: string,
  ): Promise<StreamableFile> {
    const result = await this.getImage.execute({ userId: user.id, conversationId: id, imageId });
    if (result.status === 'not_found') {
      throw new NotFoundException();
    }
    return new StreamableFile(result.png, { type: 'image/png' });
  }
}
