import { errorMessage } from './research/collect-trial';
import { main } from './study';
if (require.main === module) {
  main('IMAGE').catch((error: unknown) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
