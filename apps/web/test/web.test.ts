import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SITE_COPY } from '../src/content/site.ts';
import { addRemedyToDraft, removeRemedyFromDraft } from '../src/scripts/clinic-desk-core.ts';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(TEST_DIR, '..');

function collectFiles(rootDir: string, extensions: ReadonlySet<string>): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, extensions));
    } else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('clinic-desk-core', () => {
  it('adds unique remedies and removes by index', () => {
    const step1 = addRemedyToDraft([], { remedy: 'Arsenicum Album', potency: '200C', dose: '4 pills BD' });
    const step2 = addRemedyToDraft(step1, { remedy: 'Arsenicum Album', potency: '200C', dose: '4 pills BD' });
    const step3 = addRemedyToDraft(step2, { remedy: 'Bryonia', potency: '200C', dose: '4 pills BD' });
    assert.equal(step2.length, 1);
    assert.equal(step3.length, 2);
    const step4 = removeRemedyFromDraft(step3, 0);
    assert.equal(step4.length, 1);
    assert.equal(step4[0]?.remedy, 'Bryonia');
  });
});

describe('bilingual site parity', () => {
  it('keeps matching section lengths in English and Hindi', () => {
    assert.equal(SITE_COPY.en.desk.samples.length, SITE_COPY.hi.desk.samples.length);
    assert.equal(SITE_COPY.en.privacy.roles.length, SITE_COPY.hi.privacy.roles.length);
    assert.equal(SITE_COPY.en.books.volumes.length, SITE_COPY.hi.books.volumes.length);
    assert.equal(SITE_COPY.en.workflow.items.length, SITE_COPY.hi.workflow.items.length);
    assert.equal(SITE_COPY.en.download.platforms.length, SITE_COPY.hi.download.platforms.length);
    assert.equal(SITE_COPY.en.faq.items.length, SITE_COPY.hi.faq.items.length);
    assert.equal(SITE_COPY.en.privacyPage.sections.length, SITE_COPY.hi.privacyPage.sections.length);
  });
});

describe('static assets & offline purity', () => {
  it('includes all bespoke illustration components and interaction scripts', () => {
    const requiredFiles = [
      'src/components/HeroScene.astro',
      'src/components/illustrations/VoiceEngineGraphic.astro',
      'src/components/illustrations/ClassicalLibraryGraphic.astro',
      'src/components/illustrations/WorkflowIcons.astro',
      'src/components/illustrations/PrivacySyncGraphic.astro',
      'src/components/illustrations/DeviceShowcaseGraphic.astro',
      'src/scripts/illustrations.ts',
    ];

    for (const relPath of requiredFiles) {
      const fullPath = path.join(WEB_ROOT, relPath);
      assert.equal(fs.existsSync(fullPath), true, `Expected file to exist: ${relPath}`);
    }
  });

  it('contains zero external http:// or https:// URLs under src/ and public/', () => {
    const allowedExtensions = new Set(['.astro', '.ts', '.css', '.svg']);
    const files = [
      ...collectFiles(path.join(WEB_ROOT, 'src'), allowedExtensions),
      ...collectFiles(path.join(WEB_ROOT, 'public'), allowedExtensions),
    ];

    assert.ok(files.length > 0, 'Expected source and public files to scan');

    const urlPattern = /https?:\/\/[^\s"'<>`)\]]+/gi;
    const allowedNamespace = /^https?:\/\/(?:www\.)?(?:schema\.org|w3\.org)(?:\/|$)/i;
    const violations: string[] = [];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      const matches = content.match(urlPattern);
      if (!matches) continue;
      for (const url of matches) {
        if (!allowedNamespace.test(url)) {
          violations.push(`${path.relative(WEB_ROOT, filePath)}: ${url}`);
        }
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Found unexpected external URLs:\n${violations.join('\n')}`,
    );
  });
});
