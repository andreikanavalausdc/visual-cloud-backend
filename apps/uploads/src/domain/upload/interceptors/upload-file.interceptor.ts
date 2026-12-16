import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Injectable, PayloadTooLargeException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { maxUploadBytes } from '../constants/upload.constants';

@Injectable()
export class UploadFileInterceptor extends FileInterceptor('file', {
  defParamCharset: 'utf8',
  limits: { fileSize: maxUploadBytes + 1, files: 1, fields: 2, parts: 4, fieldSize: 64 },
}) {
  override async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new RequestError('UPLOAD_TOO_LARGE');
      }
      throw error;
    }
  }
}
