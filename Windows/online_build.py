"""Build a per-user installer from the verified Windows portable release."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile


def hash_range(stream, length):
    digest = hashlib.sha256()
    while length:
        chunk = stream.read(min(length, 1024 * 1024))
        if not chunk:
            raise ValueError('Unexpected end of file')
        digest.update(chunk)
        length -= len(chunk)
    return digest.hexdigest()


def component(path, name, url, digest, omit=()):
    size = path.stat().st_size
    spans = []
    with ZipFile(path) as archive:
        members = sorted(archive.infolist(), key=lambda entry: entry.header_offset)
        if set(omit) - set(archive.namelist()):
            raise ValueError(f'Unexpected {name} ZIP layout')
        start = 0
        for index, entry in enumerate(members):
            if entry.filename in omit:
                if entry.header_offset > start:
                    spans.append((start, entry.header_offset))
                start = members[index + 1].header_offset if index + 1 < len(members) else archive.start_dir
        spans.append((start, size))
    parts = []
    with path.open('rb') as source:
        for begin, end in spans:
            source.seek(begin)
            parts.append(dict(Offset=begin, Size=end - begin, Hash=hash_range(source, end - begin)))
    return dict(Name=name, URL=url, Hash=digest, Size=size, Parts=parts)


def pe_bounds(header):
    offset = struct.unpack_from('<I', header, 60)[0]
    if header[:2] != b'MZ' or header[offset:offset + 6] != b'PE\0\0\x64\x86':
        raise ValueError('Expected a Windows x64 executable')
    count, = struct.unpack_from('<H', header, offset + 6)
    opt_size, = struct.unpack_from('<H', header, offset + 20)
    table = offset + 24 + opt_size
    sections = {}
    for i in range(count):
        pos = table + 40 * i
        size, raw = struct.unpack_from('<II', header, pos + 16)
        if size:
            sections[header[pos:pos + 8].rstrip(b'\0')] = raw
    return min(sections.values()), sections[b'.rsrc']


def embed_branding(portable, desktop, payload):
    with portable.open('Orvlet/Orvlet.exe') as branded, desktop.open('electron.exe') as stock:
        bounds = pe_bounds(branded.read(4096))
        if bounds != pe_bounds(stock.read(4096)):
            raise ValueError('Orvlet and Electron have different PE layouts')
        header, resources = bounds
        branded.seek(0)
        payload.writestr('branding/head', branded.read(header))
        stock.seek(header)
        length = resources - header
        if hash_range(stock, length) != hash_range(branded, length):
            raise ValueError('The branded executable has unexpected changes before its resources')
        payload.writestr('branding/tail', branded.read())
        return header, length


def build_online(scratch, portable_path, electron, chromium, desktop_spec, browser_spec):
    folder = Path(__file__).resolve().parent
    source = scratch / 'online'
    shutil.copytree(folder / 'online', source)
    spec = dict(Desktop=desktop_spec, Browser=browser_spec, Files=[])
    with (ZipFile(portable_path) as portable, ZipFile(electron) as desktop,
          ZipFile(chromium) as browser, ZipFile(source / 'app.zip', 'w', ZIP_DEFLATED) as payload):
        spec['Version'] = json.loads(portable.read('Orvlet/resources/app/package.json'))['version']
        spec['HeaderSize'], spec['UnchangedSize'] = embed_branding(portable, desktop, payload)
        for info in sorted(portable.infolist(), key=lambda f: f.filename):
            root, _, path = info.filename.partition('/')
            if root != 'Orvlet' or not path or any(p in ('', '.', '..') for p in path.split('/')) or '\\' in path:
                raise ValueError(f'Unexpected release path {info.filename}')
            if path.startswith('resources/app/') or path == 'SourceRuntime/LICENSE':
                source_name, member = 'app', path
                payload.writestr(path, portable.read(info))
            elif path.startswith('SourceRuntime/'):
                source_name, member = 'Chromium', 'chrome-win/' + path.removeprefix('SourceRuntime/')
                browser.getinfo(member)
            else:
                source_name = 'Electron'
                member = {'Orvlet.exe': 'electron.exe', 'Orvlet_wer.dll': 'electron_wer.dll'}.get(path, path)
                desktop.getinfo(member)
            with portable.open(info) as stream:
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
            spec['Files'].append(dict(Path=path, Source=source_name, Member=member, Hash=digest, Size=info.file_size))
    (source / 'manifest.json').write_text(json.dumps(spec, sort_keys=True, separators=(',', ':')), encoding='utf-8')
    go = shutil.which('go')
    if not go:
        raise RuntimeError('Install Go 1.22 or newer to build online setup.')
    env = dict(os.environ, GO111MODULE='off', CGO_ENABLED='0', GOTOOLCHAIN='local',
               ORVLET_SETUP_ELECTRON=str(electron.resolve()), ORVLET_SETUP_CHROMIUM=str(chromium.resolve()),
               ORVLET_SETUP_PORTABLE=str(portable_path.resolve()))
    subprocess.run([go, 'test', '-count=1', '-timeout=8m', '.'], cwd=source, env=env, check=True)
    exe = source / 'Orvlet-Setup.exe'
    subprocess.run([go, 'build', '-trimpath', '-ldflags=-s -w -buildid=', '-o', str(exe), '.'],
                   cwd=source, env=dict(env, GOOS='windows', GOARCH='amd64'), check=True)
    with exe.open('rb') as stream:
        verify_setup_header(stream.read(4096))
    go_root = subprocess.check_output([go, 'env', 'GOROOT'], cwd=source, env=env, text=True).strip()
    output = portable_path.with_name('Orvlet-Windows-x64-Setup.zip')
    with tempfile.NamedTemporaryFile(dir=output.parent, suffix='.tmp', delete=False) as tmp:
        candidate = Path(tmp.name)
    try:
        with ZipFile(candidate, 'w', ZIP_DEFLATED, compresslevel=9) as package:
            package.write(exe, exe.name)
            package.write(Path(go_root) / 'LICENSE', 'Go-LICENSE.txt')
        with ZipFile(candidate) as package:
            if package.testzip() or package.read(exe.name) != exe.read_bytes():
                raise ValueError('Damaged setup ZIP')
        size = candidate.stat().st_size
        if size >= 50_000_000:
            raise ValueError(f'Setup exceeds the transfer limit ({size} bytes)')
        candidate.chmod(0o644)
        os.replace(candidate, output)
    finally:
        candidate.unlink(missing_ok=True)
    transfer = sum(p['Size'] for c in (desktop_spec, browser_spec) for p in c['Parts'])
    print(f'{output}: {size:,} bytes. First download: {transfer:,} bytes. Verified {len(spec["Files"])} files.')


def verify_setup_header(header):
    offset = struct.unpack_from('<I', header, 60)[0]
    if header[:2] != b'MZ' or header[offset:offset + 6] != b'PE\0\0\x64\x86':
        raise ValueError('Invalid Windows x64 installer')
