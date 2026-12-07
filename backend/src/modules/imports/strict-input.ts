import { Transform, type TransformCallback } from 'node:stream';
import { ImportProcessingError } from './import-error.js';
import { importLimits } from './import-limits.js';

// Caractères de contrôle volontairement recherchés : un fichier importé qui en contient est refusé.
// eslint-disable-next-line no-control-regex
const forbiddenControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

export class StrictInputTransform extends Transform {
  byteCount = 0;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private prefix = Buffer.alloc(0);

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.byteCount += chunk.length;
    if (this.byteCount > importLimits.maxFileBytes) {
      callback(new ImportProcessingError('FILE_TOO_LARGE', 'Le fichier dépasse la limite de 25 Mio.', 413));
      return;
    }

    try {
      if (this.prefix.length < 4) {
        this.prefix = Buffer.concat([this.prefix, chunk.subarray(0, 4 - this.prefix.length)]);
        if (isZipSignature(this.prefix)) {
          callback(new ImportProcessingError('ZIP_NOT_SUPPORTED', 'Les fichiers ZIP ne sont pas acceptés.', 415));
          return;
        }
      }

      const decoded = this.decoder.decode(chunk, { stream: true });
      if (forbiddenControls.test(decoded)) {
        callback(new ImportProcessingError('INVALID_TEXT', 'Le fichier contient des caractères de contrôle interdits.'));
        return;
      }

      callback(null, chunk);
    } catch {
      callback(new ImportProcessingError('INVALID_UTF8', 'Le fichier doit être encodé en UTF-8 valide.'));
    }
  }

  override _flush(callback: TransformCallback): void {
    try {
      const decoded = this.decoder.decode();
      if (forbiddenControls.test(decoded)) {
        callback(new ImportProcessingError('INVALID_TEXT', 'Le fichier contient des caractères de contrôle interdits.'));
        return;
      }
      callback();
    } catch {
      callback(new ImportProcessingError('INVALID_UTF8', 'Le fichier doit être encodé en UTF-8 valide.'));
    }
  }
}

function isZipSignature(bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06) ||
    (bytes[2] === 0x07 && bytes[3] === 0x08)
  );
}
