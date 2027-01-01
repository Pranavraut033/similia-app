// Compiles the Kotlin that has no Android in it and runs it on a plain JVM. Needs Java and a Kotlin compiler
// in the Gradle cache (any earlier Android build leaves one); without them it is skipped, and says so.
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

const cache = join(homedir(), '.gradle/caches/modules-2/files-2.1');
const jar = (path: string) => globSync(join(cache, path)).filter((p) => !p.includes('sources')).sort().at(-1);
const compiler = ['kotlin-compiler-embeddable', 'kotlin-script-runtime', 'kotlin-stdlib'].map((n) => jar(`org.jetbrains.kotlin/${n}/2.2.21/*/*.jar`));
const libs = [...compiler, jar('org.jetbrains.kotlin/kotlin-reflect/2.2.*/*/*.jar'), jar('org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.8.0/*/*.jar'), jar('org.jetbrains.intellij.deps/trove4j/*/*/*.jar'), jar('org.jetbrains/annotations/*/*/*.jar')];
let missing = libs.some((l) => !l) ? 'no Kotlin compiler in the Gradle cache' : '';
try {
  execFileSync('java', ['-version'], { stdio: 'ignore' });
} catch {
  missing = 'no Java';
}

it('writes, recovers and reads recordings', { skip: missing || false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'similia-native-'));
  try {
    const here = import.meta.dirname;
    const source = join(here, '../modules/similia-native/android/src/main/java/com/similia/nativeutil/SimaCodec.kt');
    execFileSync('java', ['-cp', libs.join(':'), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', '-no-stdlib', '-no-reflect', '-cp', compiler[2]!, '-d', join(dir, 'out'), source, join(here, 'jvm/SimaCodecTest.kt')], { stdio: ['ignore', 'ignore', 'pipe'] });
    execFileSync('java', ['-Xmx64m', '-cp', [join(dir, 'out'), compiler[2]].join(':'), 'SimaCodecTestKt', join(here, '../../../packages/core/fixtures'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    if (existsSync(dir)) rmSync(dir, { recursive: true });
  }
});
