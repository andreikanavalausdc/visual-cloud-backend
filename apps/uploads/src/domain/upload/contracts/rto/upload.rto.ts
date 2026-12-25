import type {
  AvailableFileRTO,
  FileMetadataRTO,
} from '../../../../../../../libs/shared/src/contracts/file-metadata.contract';

export type UploadRTO = FileMetadataRTO & AvailableFileRTO;
