import { UploadError } from '../exceptions/upload.error';

// Large raw images share the memory of the Uploads process. Allow one decode
// at a time and keep the number of compressed inputs waiting in memory bounded.
const maxWaitingImages = 4;
const waiting: (() => void)[] = [];
let busy = false;

export async function decodeImage<T>(decode: () => Promise<T>): Promise<T> {
  if (busy) {
    if (waiting.length >= maxWaitingImages) throw new UploadError('SERVICE_UNAVAILABLE');
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else busy = true;

  try {
    return await decode();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  }
}
