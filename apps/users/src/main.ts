import { listenOnLoopback, reportStartupFailure } from '../../../libs/bootstrap/src/http';
import { createUsersApp } from './app.module';
import { usersEnvironment } from './configs/schema.config';

async function startUsers(): Promise<void> {
  const settings = usersEnvironment.parse(process.env);
  await listenOnLoopback(await createUsersApp(settings), settings.APP_PORT);
  console.log('Users listening on 127.0.0.1:' + settings.APP_PORT);
}

startUsers().catch((error: unknown) => reportStartupFailure('Users', error));
