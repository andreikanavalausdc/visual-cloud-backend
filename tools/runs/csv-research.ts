import { errorMessage } from './research/collect-trial';
import { main } from './study';
export { prepare, refreshTrials, runSplit } from './study';
if (require.main === module) {
  main('CSV').catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
