import {
  Body,
  Get,
  Header,
  Headers,
  Param,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

import type { CsvForecastMetadata } from '../../../../../../libs/shared/src/contracts/csv-forecast.contract';
import { InternalController } from '../../../../../../libs/shared/src/decorators/internal-controller.decorator';
import {
  parseUploadDTO,
  registerOutputDTO,
  uploadFileDTO,
  uploadIdDTO,
  uploadOwnerDTO,
} from '../contracts/dto/upload.dto';
import type { UploadRTO } from '../contracts/rto/upload.rto';
import { InternalUploadsGuard } from '../guards/upload-access.guard';
import { mapUploadToRTO } from '../helpers/map-upload-to-upload-rto.helper';
import { toUploadHttpError } from '../helpers/to-upload-http-error.helper';
import { uploadMimeType } from '../helpers/validate-image.helper';
import { UploadFileInterceptor } from '../interceptors/upload-file.interceptor';
import { UploadsService } from '../services/uploads.service';

@ApiExcludeController()
@UseGuards(InternalUploadsGuard)
@InternalController('', 1)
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
    const dto = parseUploadDTO(registerOutputDTO, body);
    const upload = await this.uploads
      .register({
        kind: 'output',
        ownerId: dto.owner_id,
        attemptId,
        format: 'image_format' in dto ? dto.image_format : dto.delimiter,
        originalName: file.originalname,
        content: file.buffer,
      })
      .catch(toUploadHttpError);
    return { upload_id: upload.id };
  }

  @Get('attempts/:attemptId/output')
  @Header('Cache-Control', 'no-store')
  async getAttemptOutput(@Param('attemptId') rawId: string, @Query() query: unknown): Promise<UploadRTO> {
    const attemptId = parseUploadDTO(uploadIdDTO, rawId);
    const dto = parseUploadDTO(uploadOwnerDTO, query);
    const upload = await this.uploads.getAttemptOutput({ ownerId: dto.owner_id, attemptId }).catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get('uploads/:id/run-input')
  @Header('Cache-Control', 'no-store')
  async getRunInput(
    @Param('id') rawId: string,
    @Query() query: unknown,
    @Headers('x-forecast-history') history?: string,
  ): Promise<UploadRTO & CsvForecastMetadata> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const dto = parseUploadDTO(uploadOwnerDTO, query);
    const { upload, metadata } = await this.uploads
      .getRunInput({ ownerId: dto.owner_id, id }, history === 'csv')
      .catch(toUploadHttpError);
    return { ...mapUploadToRTO(upload), ...metadata };
  }

  @Get('uploads/:id')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async read(@Param('id') rawId: string, @Query() query: unknown): Promise<StreamableFile> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const dto = parseUploadDTO(uploadOwnerDTO, query);
    const { upload, content } = await this.uploads.readFile({ ownerId: dto.owner_id, id }).catch(toUploadHttpError);
    return new StreamableFile(content, { type: uploadMimeType(upload.imageFormat), disposition: 'attachment' });
  }
}
