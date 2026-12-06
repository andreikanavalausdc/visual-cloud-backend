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

import { parseUploadDTO, registerOutputDTO, uploadFileDTO, uploadIdDTO, uploadOwnerDTO } from '../contracts/upload.dto';
import { mapUploadToRTO, type UploadRTO } from '../contracts/upload.rto';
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
    const dto = parseUploadDTO(registerOutputDTO, body);
    const upload = await this.uploads
      .register({
        kind: 'output',
        ownerId: dto.owner_id,
        attemptId,
        delimiter: dto.delimiter,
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
  async getRunInput(@Param('id') rawId: string, @Query() query: unknown): Promise<UploadRTO> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const dto = parseUploadDTO(uploadOwnerDTO, query);
    const upload = await this.uploads.getRunInput({ ownerId: dto.owner_id, id }).catch(toUploadHttpError);
    return mapUploadToRTO(upload);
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
