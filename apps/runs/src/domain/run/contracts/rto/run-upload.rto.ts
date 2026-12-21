import type {
  AvailableFileRTO,
  FileMetadataRTO,
} from '../../../../../../../libs/shared/src/contracts/file-metadata.contract';

export type RunUploadRTO = FileMetadataRTO &
  (AvailableFileRTO | { state: 'EXPIRED'; availability: { can_download: false; reason: 'UPLOAD_EXPIRED' } });
