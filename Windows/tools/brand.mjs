import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { Data, Resource } from 'resedit';

const [input, output, assets, manifest] = process.argv.slice(2);
const {version: release} = JSON.parse(fs.readFileSync(manifest, 'utf8'));
const match = /^(\d+)\.(\d+)\.(\d+)-win\.(\d+)$/.exec(release);
assert.ok(match, 'Expected a Windows release version');
const components = match.slice(1).map(Number);
assert.ok(components.every(component => component <= 65535));
const exe = NtExecutable.from(fs.readFileSync(input), { ignoreCert: true });
function codeSections(pe) {
  return pe.getAllSections().filter(({ info }) => (info.characteristics & 0x20000000) !== 0)
    .map(({ info, data }) => [info.name, info.virtualAddress, createHash('sha256').update(Buffer.from(data)).digest('hex')]);
}
const originalCode = codeSections(exe);
const resources = NtExecutableResource.from(exe);
const icons = [16, 32, 128, 256].map(size => {
  const png = fs.readFileSync(path.join(assets, `icon_${size}x${size}@1x.png`));
  return Data.RawIconItem.from(png, size, size, 32);
});
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
assert.ok(groups.length);
for (const { id, lang } of groups) {
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
}
const [version] = Resource.VersionInfo.fromEntries(resources.entries);
version.setFileVersion(...components);
version.setProductVersion(...components);
for (const lang of version.getAllLanguagesForStringValues()) {
  version.setStringValues(lang, { CompanyName: 'Orvlet', FileDescription: 'Orvlet',
    InternalName: 'Orvlet', OriginalFilename: 'Orvlet.exe', ProductName: 'Orvlet' });
}
version.outputToResourceEntries(resources.entries);
resources.outputResource(exe, false, true);
fs.writeFileSync(output, Buffer.from(exe.generate()));
const branded = NtExecutable.from(fs.readFileSync(output));
assert.deepEqual(codeSections(branded), originalCode);
const sections = branded.getAllSections().map(s => s.info).sort((a, b) => a.virtualAddress - b.virtualAddress);
const alignment = branded.getSectionAlignment();
for (const [i, section] of sections.slice(0, -1).entries()) {
  const span = Math.ceil(Math.max(section.virtualSize, section.sizeOfRawData) / alignment) * alignment;
  assert.ok(section.virtualAddress + span <= sections[i + 1].virtualAddress, 'Overlapping ' + section.name);
}
const saved = NtExecutableResource.from(branded);
const [info] = Resource.VersionInfo.fromEntries(saved.entries);
const strings = info.getStringValues(info.getAllLanguagesForStringValues()[0]);
assert.equal(strings.OriginalFilename, 'Orvlet.exe');
assert.equal(strings.FileVersion, components.join('.'));
assert.equal(strings.ProductVersion, components.join('.'));
assert.equal(Resource.IconGroupEntry.fromEntries(saved.entries)[0].icons.length, icons.length);
