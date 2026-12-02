"""Build the portable Windows release or check its bundled application."""
import argparse
import hashlib
import os
from pathlib import Path
import platform
import posixpath
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

WINDOWS = Path(__file__).resolve().parent
ROOT = WINDOWS.parent
VERSION = '45.5.0'
HASHES = {
    'win32-x64': '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd',
    'darwin-arm64': '00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245',
}
CHROMIUM_REVISION = '1758006'  # Chromium 160.0.8195.0, source 381fa7aa031aec3c63645a542dc9f1600d69cb2b.
CHROMIUM_ARCHIVES = {
    'Win_x64': ('chrome-win', '18fd7aa8b81aec1a3a2f3dffde83635e0dab000fe3c9af9ea7f3ecfdcf25c8b5'),
    'Mac_Arm': ('chrome-mac', 'fa0a2095bd715545242acd8f317cfd4e8ab2241e7aaaced84746584697f5ed87'),
}
CHROMIUM_LICENSE = WINDOWS / 'CHROMIUM-LICENSE.txt'
# The upstream snapshot also contains its interactive test suite and standalone installer.
CHROMIUM_OMIT = {'chrome-win/interactive_ui_tests.exe', 'chrome-win/setup.exe'}
# Hash the installed source browser tree even if the upstream archive is absent.
CHROMIUM_TREE = '4e256b08e712a88b5837c9f22b678865aa69e25e217e70aafab9e7d16174ea46'
ELECTRON_PATHS = '5cfda5e08d0c747b75f2b63bd1355b2230b3b7b31760a772ea0a3513dd26bd43'
RELEASE = ROOT / 'dist/Orvlet-Windows-x64.zip'
ASSETS = ROOT / 'Orvlet/Assets.xcassets/AppIcon.appiconset'
# Only these source files enter the release, independently of local profile or checkout contents.
FILES = (
    'web-markup.mjs','ui/task-ranking.mjs','presentation-rules.mjs','method-store.mjs','model-options.cjs','preferences.cjs','ui/preferences.mjs','ui/command-window.mjs','source-session.cjs','capsule.cjs','capsule-preload.cjs','ui/capsule.html','ui/capsule.css','ui/capsule.mjs',
    'live-data.mjs','public-data.mjs','card-reminders.mjs','ui/card-details.mjs','ui/notification-sound.mjs',
    'player-controls.cjs','music-queue.mjs','ui/music.mjs','task-code.cjs','workspace-actions.mjs','workspace.mjs','ui/workspace.mjs',
    'work-file.cjs','work-file-model.mjs',
    'package.json', 'main.cjs', 'preload.cjs', 'profile.cjs', 'media.cjs', 'model.mjs', 'shortcut.cjs',
    'core.mjs', 'rates.mjs', 'ui/index.html', 'ui/app.mjs', 'ui/elements.mjs',
    'ui/currency.mjs', 'ui/style.css', 'ui/tones.css', 'ui/task-clicks.mjs', 'source/player.html', 'source/record.html', 'source/local.css',
    'requests.mjs', 'decisions.mjs', 'collection.mjs',
    'browser-card.mjs', 'browser-dom.mjs', 'browser.mjs', 'ui/browser.mjs',
    'calendar-model.mjs', 'calendar-graph.mjs', 'calendar.mjs', 'calendar-outlook.ps1',
    'ui/calendar.mjs', 'ui/calendar-connection.mjs',
    'source-panel.cjs', 'embed-source.cjs', 'source/panel.html', 'source/panel.css', 'source/panel-preload.cjs',
    'memory.mjs', 'memory-site.mjs', 'ui/memory.mjs',
    'extensions.cjs', 'chromium-pipe.cjs', 'native-browser.cjs', 'native-page.cjs', 'native-history.cjs', 'ui/extensions.mjs', 'ui/archive.mjs',
)


def sources():
    return {**{name: WINDOWS / name for name in FILES}, 'icon.png': ASSETS / 'icon_256x256@1x.png',
            'source/adblock-helper.js': ROOT / 'Orvlet/Resources/adblock-helper.js'}


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch_archive(name, url, sha256, scratch, cache):
    archive = cache / name if cache and (cache / name).is_file() else scratch / name
    if not archive.exists():
        subprocess.run(['curl.exe' if os.name == 'nt' else 'curl', '-fLsS', '--retry', '2',
                        '--max-time', '600', '--output', str(archive), url], check=True)
    if digest(archive) != sha256:
        raise ValueError(f'Unexpected SHA-256 for {name}')
    return archive


def runtime(target, scratch, cache):
    name = f'electron-v{VERSION}-{target}.zip'
    url = f'https://github.com/electron/electron/releases/download/v{VERSION}/{name}'
    return fetch_archive(name, url, HASHES[target], scratch, cache)


def source_runtime(target, scratch, cache):
    stem, sha256 = CHROMIUM_ARCHIVES[target]
    name = f'{stem}-{CHROMIUM_REVISION}.zip'
    url = f'https://storage.googleapis.com/chromium-browser-snapshots/{target}/{CHROMIUM_REVISION}/{stem}.zip'
    return fetch_archive(name, url, sha256, scratch, cache)


def install_tools(scratch):
    tools = scratch / 'tools'
    shutil.copytree(WINDOWS / 'tools', tools, ignore=shutil.ignore_patterns('node_modules'))
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    if not npm:
        raise RuntimeError('Install Node.js 22.13 or newer with npm.')
    subprocess.run([npm, 'ci', '--prefer-offline', '--ignore-scripts', '--no-fund', '--no-audit'],
                   cwd=tools, check=True)
    return tools


def check_imports():
    files = sources()
    local_import = re.compile(r"""(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\(\s*)['"](\.{1,2}/[^'"]+)['"]""")
    for name, source in files.items():
        if source.suffix not in ('.cjs', '.mjs', '.js'):
            continue
        for relative in local_import.findall(source.read_text(encoding='utf-8')):
            dependency = posixpath.normpath(posixpath.join(posixpath.dirname(name), relative))
            if dependency not in files:
                raise ValueError(f'{name} imports {dependency}, which is missing from the release list.')


def verify(archive):
    check_imports()
    with ZipFile(archive) as bundle:
        names = set(bundle.namelist())
        if len(names) != len(bundle.infolist()):
            raise ValueError('Duplicate files in the Windows release')
        required = {'Orvlet/Orvlet.exe', 'Orvlet/Orvlet_wer.dll', 'Orvlet/resources.pak',
                    'Orvlet/icudtl.dat', 'Orvlet/LICENSE', 'Orvlet/LICENSES.chromium.html'}
        if not required <= names or 'Orvlet/resources/default_app.asar' in names:
            raise ValueError('Missing Windows runtime or unexpected default app')
        prefix = 'Orvlet/resources/app/'
        if {name.removeprefix(prefix) for name in names if name.startswith(prefix)} != set(sources()) | {'source-host.exe', 'Go-LICENSE.txt', 'task-engine.cjs', 'QuickJS-LICENSE.txt'}:
            raise ValueError('Unexpected application file list')
        for name, source in sources().items():
            if bundle.read(prefix + name) != source.read_bytes():
                raise ValueError(f'Rebuild the release. Packaged {name} differs from source.')
        browser_prefix = 'Orvlet/SourceRuntime/'
        if bundle.read(browser_prefix + 'LICENSE') != CHROMIUM_LICENSE.read_bytes():
            raise ValueError('The source browser license is missing or mismatched')
        tree = hashlib.sha256()
        for name in sorted(n for n in names if n.startswith(browser_prefix) and n != browser_prefix + 'LICENSE'):
            with bundle.open(name) as entry:
                tree.update(name[len(browser_prefix):].encode() + b'\0' + hashlib.file_digest(entry, 'sha256').digest())
        if tree.hexdigest() != CHROMIUM_TREE:
            raise ValueError('The packaged source browser differs from its upstream release')
        outer = sorted(n.removeprefix('Orvlet/') for n in names if not n.startswith((prefix, browser_prefix)))
        if hashlib.sha256('\n'.join(outer).encode()).hexdigest() != ELECTRON_PATHS:
            raise ValueError('Unexpected files in the desktop runtime')
        for name in ['Orvlet/Orvlet.exe', browser_prefix + 'chrome.exe', prefix + 'source-host.exe']:
            with bundle.open(name) as exe:
                header = exe.read(4096)
            address = struct.unpack_from('<I', header, 60)[0]
            if header[:2] != b'MZ' or header[address:address+6] != b'PE\0\0\x64\x86':
                raise ValueError(f'{name} is not a Windows x64 executable')


def add_source_browser(release, archive):
    folder = 'chrome-win/'
    with ZipFile(archive) as upstream:
        for file in upstream.infolist():
            if file.is_dir() or file.filename in CHROMIUM_OMIT:
                continue
            if not file.filename.startswith(folder):
                raise ValueError('Unexpected source browser layout')
            target = 'Orvlet/SourceRuntime/' + file.filename[len(folder):]
            with upstream.open(file) as source, release.open(target, 'w') as dest:
                shutil.copyfileobj(source, dest, length=1024 * 1024)
    release.write(CHROMIUM_LICENSE, 'Orvlet/SourceRuntime/LICENSE')


def build(scratch, cache):
    check_imports()
    go = shutil.which('go')
    if not go:
        raise RuntimeError('Install Go 1.22 or newer to build the Windows source host.')
    source_host = scratch / 'source-host.exe'
    go_env = dict(os.environ, GO111MODULE='off', CGO_ENABLED='0', GOTOOLCHAIN='local', GOOS='windows', GOARCH='amd64')
    subprocess.run([go, 'build', '-trimpath', '-ldflags=-s -w -buildid=', '-o', str(source_host), '.'],
                   cwd=WINDOWS / 'source-host', env=go_env, check=True)
    go_root = subprocess.check_output([go, 'env', 'GOROOT'], env=go_env, text=True).strip()
    tools = install_tools(scratch)
    engine = scratch / 'task-engine.cjs'
    subprocess.run(['node', '-e', "require('esbuild').buildSync({entryPoints:['task-engine.cjs'],bundle:true,platform:'node',format:'cjs',outfile:process.argv[1]})", str(engine)], cwd=tools, check=True)
    original = runtime('win32-x64', scratch, cache)
    browser = source_runtime('Win_x64', scratch, cache)
    with ZipFile(original) as runtime_zip:
        runtime_zip.extract('electron.exe', scratch)
        subprocess.run(['node', str(tools / 'brand.mjs'), str(scratch / 'electron.exe'),
                        str(scratch / 'Orvlet.exe'), str(ASSETS), str(WINDOWS / 'package.json')], check=True)
        RELEASE.parent.mkdir(exist_ok=True)
        # A failed or concurrent build cannot expose a partial release.
        with tempfile.NamedTemporaryFile(dir=RELEASE.parent, suffix='.zip.tmp', delete=False) as handle:
            candidate = Path(handle.name)
        try:
            with ZipFile(candidate, 'w', ZIP_DEFLATED, compresslevel=5) as out:
                for entry in runtime_zip.infolist():
                    if entry.is_dir() or entry.filename in ('electron.exe', 'resources/default_app.asar'):
                        continue
                    name = 'Orvlet_wer.dll' if entry.filename == 'electron_wer.dll' else entry.filename
                    out.writestr('Orvlet/' + name, runtime_zip.read(entry))
                out.write(scratch / 'Orvlet.exe', 'Orvlet/Orvlet.exe')
                for name, file in sources().items():
                    out.write(file, 'Orvlet/resources/app/' + name)
                out.write(engine,'Orvlet/resources/app/task-engine.cjs')
                out.write(tools/'node_modules/@jitl/quickjs-singlefile-cjs-release-sync/LICENSE','Orvlet/resources/app/QuickJS-LICENSE.txt')
                out.write(source_host, 'Orvlet/resources/app/source-host.exe')
                out.write(Path(go_root) / 'LICENSE', 'Orvlet/resources/app/Go-LICENSE.txt')
                add_source_browser(out, browser)
            verify(candidate)
            os.replace(candidate, RELEASE)
        finally:
            candidate.unlink(missing_ok=True)
    print(f'{RELEASE.name}  SHA-256 {digest(RELEASE)}')


def check(scratch, cache):
    go_env = dict(os.environ, GO111MODULE='off', CGO_ENABLED='0', GOTOOLCHAIN='local')
    for target in ('GOOS', 'GOARCH'):
        go_env.pop(target, None)
    subprocess.run(['go', 'test', '-count=1', '.'], cwd=WINDOWS / 'source-host', env=go_env, check=True)
    tools = install_tools(scratch)
    tests = sorted((WINDOWS / 'test').glob('*.test.mjs'))
    subprocess.run(['node', '--test', *map(str, tests)], check=True, cwd=ROOT, env=dict(os.environ,NODE_PATH=str(tools/'node_modules')))
    verify(RELEASE)
    with ZipFile(RELEASE) as archive:
        archive.extractall(scratch)
    executable = scratch / 'Orvlet/Orvlet.exe'
    environment = os.environ.copy()
    environment.pop('ORVLET_CHECK_SOURCE_RUNTIME', None)
    app_args = []
    if sys.platform == 'darwin' and platform.machine() == 'arm64':
        zip_path = runtime('darwin-arm64', scratch, cache)
        subprocess.run(['ditto', '-x', '-k', str(zip_path), str(scratch / 'mac')], check=True)
        executable = scratch / 'mac/Electron.app/Contents/MacOS/Electron'
        app_args = [str(scratch / 'Orvlet/resources/app')]
        browser = source_runtime('Mac_Arm', scratch, cache)
        subprocess.run(['ditto', '-x', '-k', str(browser), str(scratch / 'source-mac')], check=True)
        environment['ORVLET_CHECK_SOURCE_RUNTIME'] = str(
            scratch / 'source-mac/chrome-mac/Chromium.app/Contents/MacOS/Chromium')
    elif os.name != 'nt':
        raise RuntimeError('Desktop check needs Windows x64 or Apple silicon macOS.')
    report = ROOT / '.local/checks' / ('windows-' + scratch.name)
    report.mkdir(parents=True)
    subprocess.run(['node', str(tools / 'desktop-check.mjs'), str(executable), str(scratch / 'profile'),
                    str(report), *app_args], check=True, cwd=ROOT, env=environment, timeout=360)
    print('Desktop verification:', report)


def online(scratch, cache):
    from online_build import build_online, component
    if not RELEASE.is_file():
        build(scratch, cache)
    verify(RELEASE)
    electron = runtime('win32-x64', scratch, cache)
    chromium = source_runtime('Win_x64', scratch, cache)
    electron_url = f'https://github.com/electron/electron/releases/download/v{VERSION}/{electron.name}'
    chromium_url = f'https://storage.googleapis.com/chromium-browser-snapshots/Win_x64/{CHROMIUM_REVISION}/chrome-win.zip'
    build_online(scratch, RELEASE, electron, chromium,
                 component(electron, 'Electron', electron_url, HASHES['win32-x64']),
                 component(chromium, 'Chromium', chromium_url, CHROMIUM_ARCHIVES['Win_x64'][1], CHROMIUM_OMIT))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['build', 'check', 'online'])
    parser.add_argument('--runtime-cache', type=Path, help='Read previously downloaded, checksum-verified archives')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=os.getenv('ORVLET_RUN_DIR'), prefix='orvlet-win-') as directory:
        {'build': build, 'check': check, 'online': online}[args.command](Path(directory), args.runtime_cache)
