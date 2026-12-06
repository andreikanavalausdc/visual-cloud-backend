import { listenOnLoopback, reportStartupFailure } from '../../../libs/bootstrap/src/http';
import { createAuthApp } from './app.module';
import { authEnvironment } from './configs/schema.config';

async function startAuth(): Promise<void> {
  const settings = authEnvironment.parse(process.env);
  await listenOnLoopback(await createAuthApp(settings), settings.APP_PORT);
  console.log('Auth listening on 127.0.0.1:' + settings.APP_PORT);
}

startAuth().catch((error: unknown) => reportStartupFailure('Auth', error));
