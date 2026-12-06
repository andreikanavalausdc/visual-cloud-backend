import { listenOnLoopback, reportStartupFailure } from '../../../libs/bootstrap/src/http';
import { createUploadsApp } from './app.module';
import { uploadsEnvironment } from './configs/schema.config';

async function main(): Promise<void> {
  const config = uploadsEnvironment.parse(process.env);
  await listenOnLoopback(await createUploadsApp(config), config.APP_PORT);
}

main().catch((error: unknown) => reportStartupFailure('Uploads', error));
