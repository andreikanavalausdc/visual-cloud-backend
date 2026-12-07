import {
  Body,
  Controller,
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
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { ApiHttpError } from '../../../../../../libs/bootstrap/src/swagger';
import { createUploadDTO, parseUploadDTO, uploadFileDTO, uploadIdDTO } from '../contracts/upload.dto';
import type { UploadRTO } from '../contracts/upload.rto';
import { mapUploadToRTO } from '../contracts/upload.rto';
import { UploadsService } from '../services/uploads.service';
import type { UploadRequest } from './upload-access.guard';
import { UploadSessionGuard } from './upload-access.guard';
import { UploadFileInterceptor } from './upload-file.interceptor';
import { toUploadHttpError } from './upload-http-error';

@ApiTags('Uploads')
@ApiCookieAuth('session')
@UseGuards(UploadSessionGuard)
@Controller('api/v1/uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post()
  @ApiCreatedResponse({ description: 'CSV upload confirmed' })
  @ApiHttpError('INVALID_REQUEST')
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('ORIGIN_FORBIDDEN')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('REQUEST_KEY_CONFLICT')
  @ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED')
  @ApiHttpError('UPLOAD_TOO_LARGE')
  @ApiHttpError('UNSUPPORTED_FILE_TYPE')
  @ApiHttpError('INPUT_INVALID')
  @ApiHttpError('INTERNAL_ERROR')
  @ApiHttpError('SERVICE_UNAVAILABLE')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(UploadFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['upload_request_key', 'file'],
      properties: {
        upload_request_key: { type: 'string', format: 'uuid' },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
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
  async getByRequest(@Req() request: UploadRequest, @Param('key') key: string): Promise<UploadRTO> {
    const uploadRequestKey = parseUploadDTO(uploadIdDTO, key);
    const upload = await this.uploads
      .getByRequest({ ownerId: request.uploadOwnerId, uploadRequestKey })
      .catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async getById(@Req() request: UploadRequest, @Param('id') rawId: string): Promise<UploadRTO> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const upload = await this.uploads.getById({ ownerId: request.uploadOwnerId, id }).catch(toUploadHttpError);
    return mapUploadToRTO(upload);
  }

  @Get(':id/download')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOkResponse({
    description: 'CSV attachment',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiHttpError('AUTH_REQUIRED')
  @ApiHttpError('RESOURCE_UNAVAILABLE')
  @ApiHttpError('UPLOAD_EXPIRED', 'UPLOAD_DELETED')
  async download(
    @Req() request: UploadRequest,
    @Param('id') rawId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const id = parseUploadDTO(uploadIdDTO, rawId);
    const { upload, content } = await this.uploads
      .readFile({ ownerId: request.uploadOwnerId, id })
      .catch(toUploadHttpError);
    response.attachment(upload.originalName).set('Content-Type', 'text/csv; charset=utf-8');
    return new StreamableFile(content);
  }
}
