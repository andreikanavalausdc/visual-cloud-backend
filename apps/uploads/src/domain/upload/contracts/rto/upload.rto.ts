export interface UploadRTO {
  id: string;
  original_name: string;
  media_kind: 'CSV';
  size_bytes: number;
  decoded_pixels: null;
  state: 'COMPLETE';
  created_at: string;
  expires_at: string | null;
  availability: { can_download: true; reason: null };
  validation: { state: 'PASSED'; safe_message: null };
}
