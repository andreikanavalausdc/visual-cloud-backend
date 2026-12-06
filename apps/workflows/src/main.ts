import { listenOnLoopback, reportStartupFailure } from '../../../libs/bootstrap/src/http';
import { createWorkflowsApp } from './app.module';
import { workflowsEnvironment } from './configs/schema.config';

async function startWorkflows(): Promise<void> {
  const settings = workflowsEnvironment.parse(process.env);
  await listenOnLoopback(await createWorkflowsApp(settings), settings.APP_PORT);
  console.log('Workflows listening on 127.0.0.1:' + settings.APP_PORT);
}

startWorkflows().catch((error: unknown) => reportStartupFailure('Workflows', error));
