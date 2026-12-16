import { applyDecorators, Controller } from '@nestjs/common';

export function InternalController(path: string, version: number): ClassDecorator {
  const basePath = `internal/v${version}`;
  return applyDecorators(Controller({ path: path ? `${basePath}/${path}` : basePath }));
}
