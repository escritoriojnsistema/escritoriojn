import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  CADUCEUS_LEFT_WING_PATH,
  CADUCEUS_SERPENT_LEFT_PATH,
  CADUCEUS_STAFF_PATH,
  CADUCEUS_VIEWBOX,
  buildCaduceusSvg,
} from '../src/ui/caduceusGeometry';

test('brand emblem geometry produces valid, self-contained SVG with unique IDs', () => {
  const svg = buildCaduceusSvg({
    background: '#112236',
    borderRadius: 24,
    padding: 10,
    size: 64,
    idPrefix: 'unit',
  });
  assert.ok(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CADUCEUS_VIEWBOX}"`));
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(svg.includes('id="unit-gold"'));
  assert.ok(svg.includes('id="unit-staff-m"'));
  assert.ok(svg.includes('id="unit-sa-m"'));
  assert.ok(svg.includes('id="unit-sb-m"'));
  assert.ok(svg.includes(CADUCEUS_STAFF_PATH));
  assert.ok(svg.includes(CADUCEUS_LEFT_WING_PATH));
  assert.ok(svg.includes(CADUCEUS_SERPENT_LEFT_PATH));
  assert.ok(svg.includes('fill="#112236"'));
  assert.ok(svg.includes('rx="24"'));
  assert.ok(!svg.includes('<script'));
});

test('UI brand components use the golden Caduceus emblem with zero legacy Scale imports', async () => {
  const brandSrc = await readFile('src/ui/Brand.tsx', 'utf8');
  assert.ok(brandSrc.includes("import { BrandEmblem } from './BrandEmblem';"));
  assert.ok(!brandSrc.includes("from 'lucide-react'"));

  const copyrightSrc = await readFile('src/features/privacy/CopyrightPage.tsx', 'utf8');
  assert.ok(copyrightSrc.includes("import { BrandEmblem } from '../../ui/BrandEmblem';"));
  assert.ok(!copyrightSrc.includes('Scale'));

  for (const file of [
    'src/app/SiteLayout.tsx',
    'src/features/access/AccessShell.tsx',
    'src/features/operation/OperationLayout.tsx',
    'src/features/privacy/InfoDialogProvider.tsx',
    'src/features/requests/RequestsPanelModal.tsx',
  ]) {
    const src = await readFile(file, 'utf8');
    assert.ok(src.includes('emblem="caduceus"'), `${file} should use caduceus emblem`);
    assert.ok(!src.includes('emblem="scale"'), `${file} should not use legacy scale emblem`);
  }
});

test('favicon.svg, offline.html, and PWA PNG icons carry the updated Caduceus emblem', async () => {
  const favicon = await readFile('public/favicon.svg', 'utf8');
  assert.ok(favicon.includes(CADUCEUS_LEFT_WING_PATH));
  assert.ok(favicon.includes(CADUCEUS_SERPENT_LEFT_PATH));
  assert.ok(!favicon.includes('>JN</text>'));

  const offline = await readFile('public/offline.html', 'utf8');
  assert.ok(offline.includes(CADUCEUS_LEFT_WING_PATH));
  assert.ok(offline.includes("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"));

  const expectedIcons = [
    { file: 'public/icons/app-192.png', size: 192 },
    { file: 'public/icons/app-512.png', size: 512 },
    { file: 'public/icons/apple-touch-icon.png', size: 180 },
  ];
  for (const { file, size } of expectedIcons) {
    const bytes = await readFile(file);
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG', `${file} must be a valid PNG`);
    assert.equal(bytes.readUInt32BE(16), size, `${file} width must be ${size}`);
    assert.equal(bytes.readUInt32BE(20), size, `${file} height must be ${size}`);
  }
});
