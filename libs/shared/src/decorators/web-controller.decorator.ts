import { applyDecorators, Controller } from '@nestjs/common';

export function WebController(path: string, version: number): ClassDecorator {
  const basePath = `api/v${version}`;
  return applyDecorators(Controller({ path: path ? `${basePath}/${path}` : basePath }));
}
