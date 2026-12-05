import { access, copyFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'public', 'sounds');
const androidRaw = process.env.SOFTLY_FORWARD_ANDROID_RAW_DIR
  ? resolve(process.env.SOFTLY_FORWARD_ANDROID_RAW_DIR)
  : join(root, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'res', 'raw');

try {
  if (!process.env.SOFTLY_FORWARD_ANDROID_RAW_DIR) {
    await access(join(root, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'));
  }
  await mkdir(androidRaw, { recursive: true });
  for (const name of ['soft-bell', 'bright-chime', 'warm-wood', 'silent']) {
    await copyFile(join(source, `${name}.wav`), join(androidRaw, `${name.replaceAll('-', '_')}.wav`));
  }
  console.log('Android notification sounds are ready.');
} catch (error) {
  console.error('Could not prepare Android notification sounds. Run `pnpm android:init` first.');
  throw error;
}
