import { listenOnLoopback, reportStartupFailure } from '../../../libs/bootstrap/src/http';
import { createRunsApp } from './app.module';
import { runsEnvironment } from './configs/schema.config';

async function startRuns(): Promise<void> {
  const settings = runsEnvironment.parse(process.env);
  await listenOnLoopback(await createRunsApp(settings), settings.APP_PORT);
  console.log('Runs listening on 127.0.0.1:' + settings.APP_PORT);
}

startRuns().catch((error: unknown) => reportStartupFailure('Runs', error));
