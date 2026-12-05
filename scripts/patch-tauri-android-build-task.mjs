import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const buildTaskPath = resolve(
  'src-tauri/gen/android/buildSrc/src/main/java/app/softlyforward/productivity/kotlin/BuildTask.kt',
);

if (!existsSync(buildTaskPath)) {
  console.error('Android project is not initialized. Run `pnpm android:init` first.');
  process.exit(1);
}

const source = readFileSync(buildTaskPath, 'utf8');
const generatedArgs = 'val args = listOf("tauri", "android", "android-studio-script");';
const patchedArgs = [
  'val cliEntrypoint = File(File(projectDir, rootDirRel), "../node_modules/@tauri-apps/cli/tauri.js").canonicalPath',
  '        val args = listOf(cliEntrypoint, "android", "android-studio-script");',
].join('\n');
const previousPatch = [
  'val cliEntrypoint = File(File(projectDir, rootDirRel).parentFile, "node_modules/@tauri-apps/cli/tauri.js").absolutePath',
  '        val args = listOf(cliEntrypoint, "android", "android-studio-script");',
].join('\n');

if (source.includes(patchedArgs)) {
  process.exit(0);
}

if (!source.includes(generatedArgs) && !source.includes(previousPatch)) {
  console.error(`Unrecognized generated Android BuildTask at ${buildTaskPath}`);
  process.exit(1);
}

writeFileSync(
  buildTaskPath,
  source.replace(source.includes(generatedArgs) ? generatedArgs : previousPatch, patchedArgs),
);
