import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import { parseUploadDTO, uploadFileDTO, uploadIdDTO, uploadOwnerDTO } from '../contracts/upload.dto';
import { UploadsService } from '../services/uploads.service';
import { InternalUploadsGuard } from './upload-access.guard';
import { UploadFileInterceptor } from './upload-file.interceptor';
import { toUploadHttpError } from './upload-http-error';

@ApiExcludeController()
@UseGuards(InternalUploadsGuard)
@Controller('internal/v1')
export class InternalUploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('attempts/:attemptId/output')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(UploadFileInterceptor)
  async registerOutput(
    @Param('attemptId') rawId: string,
    @UploadedFile() value: unknown,
    @Body() body: unknown,
  ): Promise<{ upload_id: string }> {
    const attemptId = parseUploadDTO(uploadIdDTO, rawId);
    const file = parseUploadDTO(uploadFileDTO, value);
    const dto = parseUploadDTO(uploadOwnerDTO, body);
    const upload = await this.uploads
      .register({
        kind: 'output',
        ownerId: dto.owner_id,
        attemptId,
        originalName: file.originalname,
        content: file.buffer,
      })
      .catch(toUploadHttpError);
    return { upload_id: upload.id };
  }

  @Get('uploads/:id')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async read(@Param('id') rawId: string, @Query() query: unknown): Promise<StreamableFile> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const dto = parseUploadDTO(uploadOwnerDTO, query);
    const content = await this.uploads.read({ ownerId: dto.owner_id, id }).catch(toUploadHttpError);
    return new StreamableFile(content, { type: 'text/csv; charset=utf-8', disposition: 'attachment' });
  }
}
