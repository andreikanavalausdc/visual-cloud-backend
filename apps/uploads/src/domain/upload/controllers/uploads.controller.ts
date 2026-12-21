import {
  Body,
  Get,
  Header,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { WebController } from '../../../../../../libs/shared/src/decorators/web-controller.decorator';
import { createUploadDTO, parseUploadDTO, uploadFileDTO, uploadIdDTO } from '../contracts/dto/upload.dto';
import type { UploadRTO } from '../contracts/rto/upload.rto';
import { ApiCreateUpload, ApiDownloadUpload, ApiGetUpload } from '../decorators/upload-swagger.decorator';
import type { UploadRequest } from '../guards/upload-access.guard';
import { UploadSessionGuard } from '../guards/upload-access.guard';
import { mapUploadToRTO } from '../helpers/map-upload-to-upload-rto.helper';
import { toUploadHttpError } from '../helpers/to-upload-http-error.helper';
import { uploadMimeType } from '../helpers/validate-image.helper';
import { UploadFileInterceptor } from '../interceptors/upload-file.interceptor';
import { UploadsService } from '../services/uploads.service';

@ApiTags('Uploads')
@ApiCookieAuth('session')
@UseGuards(UploadSessionGuard)
@WebController('uploads', 1)
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(UploadFileInterceptor)
  @ApiCreateUpload()
  async create(
    @Req() request: UploadRequest,
    @UploadedFile() value: unknown,
    @Body() body: unknown,
  ): Promise<UploadRTO> {
    const file = parseUploadDTO(uploadFileDTO, value);
    const dto = parseUploadDTO(createUploadDTO, body);
    const upload = await this.uploads
      .register({
        kind: 'input',
        ownerId: request.uploadOwnerId,
        uploadRequestKey: dto.upload_request_key,
        originalName: file.originalname,
        content: file.buffer,
      })
      .catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get('by-request/:key')
  @Header('Cache-Control', 'no-store')
  @ApiGetUpload()
  async getByRequest(@Req() request: UploadRequest, @Param('key') key: string): Promise<UploadRTO> {
    const uploadRequestKey = parseUploadDTO(uploadIdDTO, key);
    const upload = await this.uploads
      .getByRequest({ ownerId: request.uploadOwnerId, uploadRequestKey })
      .catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiGetUpload()
  async getById(@Req() request: UploadRequest, @Param('id') rawId: string): Promise<UploadRTO> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const upload = await this.uploads.getById({ ownerId: request.uploadOwnerId, id }).catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get(':id/download')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiDownloadUpload()
  async download(
    @Req() request: UploadRequest,
    @Param('id') rawId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const { upload, content } = await this.uploads
      .readFile({ ownerId: request.uploadOwnerId, id })
      .catch(toUploadHttpError);
    response.attachment(upload.originalName).set('Content-Type', uploadMimeType(upload.imageFormat));
    return new StreamableFile(content);
  }
}
