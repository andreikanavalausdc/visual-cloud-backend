import type { UserProfile } from '../../../../../../../libs/shared/src/contracts/user-profile';
import type { sessionCapabilities } from '../../constants/session-capabilities.constants';

export interface SessionRTO {
  user: UserProfile;
  capabilities: typeof sessionCapabilities;
}
