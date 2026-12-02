#!/usr/bin/env python3
"""Run local Debug-app suites, or an explicitly selected live generation benchmark."""
from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import tempfile
from pathlib import Path
from urllib.request import urlopen

if os.name != 'nt':
    from build_workspace import native_check_profile, use_workspace

ROOT = Path(__file__).resolve().parents[1]
SUITES = {
    'memory': ('--memory-check', 'orvlet-memory-checks.json'),
    'state-machines': ('--state-machine-check', 'orvlet-state-machine-checks.json'),
    'system-browser': ('--system-browser-check', 'orvlet-system-browser-checks.json'),
    'native-browser': ('--native-browser-check', 'orvlet-native-browser-checks.json'),
    'native-video': ('--native-browser-check', 'orvlet-native-video-checks.json'),
    'model-api': ('--model-api-check', 'orvlet-model-api-checks.json'),
    'local-data': ('--local-data-check', 'orvlet-local-data-checks.json'),
    'builtin-cards': ('--builtin-cards-check', 'orvlet-builtin-cards-checks.json'),
    'setup': ('--setup-check', 'orvlet-setup-checks.json'),
    'task-history': ('--task-history-check', 'orvlet-task-history-checks.json'),
    'self': ('--self-check', 'orvlet-checks.json'),
    'consistency': ('--consistency-check', 'orvlet-consistency-checks.json'),
    'side-screen': ('--side-screen-check', 'orvlet-side-screen-checks.json'),
    'command-window': ('--command-window-check', 'orvlet-command-window-checks.json'),
    'listening': ('--listening-check', 'orvlet-listening-checks.json'),
    'music': ('--music-check', 'orvlet-music-check.json'),
    'motion': ('--motion-check', 'orvlet-motion-checks.json'),
    'readings': ('--data-reading-check', 'orvlet-reading-checks.json'),
    'generation': ('--generation-recovery-check', 'orvlet-generation-checks.json'),
    'source-window': ('--source-window-check', 'orvlet-motion-checks.json'),
    'protection': ('--protection-check', 'orvlet-protection-checks.json'),
}


# Only these suites are audited to avoid visible windows, activation and user media.
BACKGROUND_SUITES = ('state-machines', 'model-api', 'memory')

def verify_report(path: Path, started: float) -> int:
    if not path.is_file() or path.stat().st_mtime < started:
        raise RuntimeError('Missing or stale suite report')
    report = json.loads(path.read_text())
    count = len(report.get('checks', []))
    if count == 0 or not (report.get('ok') is True or report.get('passed') == count):
        raise RuntimeError('Suite report did not confirm success; inspect local logs')
    return count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    build_mode = parser.add_mutually_exclusive_group()
    build_mode.add_argument('--skip-build', action='store_true')
    build_mode.add_argument('--native', action='store_true', help='Build and test native Chromium in a temporary directory')
    parser.add_argument('--cef', choices=['standard', 'media'], help='Select the CEF distribution for --native')
    parser.add_argument('--app', type=Path, help='Explicit native test executable')
    parser.add_argument('--generative-latency', type=Path, metavar='REPORT_DIR',
                        help='Opt in to a live provider benchmark with synthetic requests in offscreen windows')
    parser.add_argument('--latency-repeats', type=int, choices=range(1, 11), metavar='N', default=1,
                        help='Independent cold-design trials per synthetic task (1–10)')
    parser.add_argument('--latency-case', metavar='CASE', help='Run one named synthetic case')
    parser.add_argument('--full', action='store_true', help='Run all background-safe suites; add --show-ui for visible UI suites')
    parser.add_argument('--show-ui', action='store_true', help='Explicitly allow test windows and focus changes')
    parser.add_argument('suites', nargs='*', help=', '.join(SUITES))
    args = parser.parse_args()
    if args.cef and not args.native:
        parser.error('--cef requires --native')
    if not args.generative_latency and (args.latency_case or args.latency_repeats != 1):
        parser.error('Latency options require the live benchmark')
    if args.generative_latency and (args.full or args.suites or args.show_ui):
        parser.error('Run the background live benchmark separately from local suites')
    if args.full and args.suites:
        parser.error('Choose --full or explicit suites, not both')
    offline_suites = [name for name in SUITES if name != 'native-video']
    selected = list(dict.fromkeys(args.suites or (offline_suites if args.full and args.show_ui else BACKGROUND_SUITES)))
    if any(name not in SUITES for name in selected):
        parser.error('Only local suite names are accepted: ' + ', '.join(SUITES))
    if not args.show_ui and any(name not in (*BACKGROUND_SUITES, 'task-history', 'system-browser', 'native-browser', 'native-video') for name in selected):
        parser.error('This suite may show windows. Use background suites by default; --show-ui is an explicit opt-in.')
    def interrupted(signum, frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    if sys.platform != 'darwin':
        parser.error('Native checks require a logged-in macOS desktop session')
    executable = Path('Build/Products/Debug/Orvlet.app/Contents/MacOS/Orvlet')
    if args.native and args.app:
        parser.error('--native builds its own test executable')
    if args.skip_build:
        app = args.app.resolve() if args.app else ROOT / '.build' / executable
        if not app.is_file():
            parser.error('Debug app missing; build a Debug app or omit --skip-build')
        return run_suites(args, parser, selected, app)

    with tempfile.TemporaryDirectory(prefix='orvlet-test-build-') as temporary:
        build_root = Path(temporary)
        if args.native:
            subprocess.run([sys.executable, str(ROOT / 'scripts/build-native-chromium.py'),
                            'Debug', '--build-root', temporary, *(['--cef', args.cef] if args.cef else [])],
                           cwd=ROOT, check=True)
        else:
            subprocess.run([str(ROOT / 'scripts/build.sh'), 'Debug'], cwd=ROOT, check=True,
                           env={**os.environ, 'ORVLET_DERIVED_DATA': temporary})
        app = args.app.resolve() if args.app else build_root / executable
        if not app.is_file():
            parser.error('Debug test executable missing')
        return run_suites(args, parser, selected, app)


def run_suites(args, parser, selected, app):
    if args.generative_latency:
        folder = args.generative_latency.resolve()
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='orvlet-live-card-profile-') as profile:
            return subprocess.run([str(app), '--generative-latency', '--allow-live-services', '--background-checks'],
                cwd=ROOT, env={**os.environ, 'ORVLET_NATIVE_CHECK_PROFILE': profile,
                               'ORVLET_LATENCY_OUTPUT': str(folder), 'ORVLET_LATENCY_REPEATS': str(args.latency_repeats),
                               **({'ORVLET_LATENCY_CASE': args.latency_case} if args.latency_case else {})},
                timeout=480 * args.latency_repeats).returncode
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(('127.0.0.1', 19244))
        except OSError:
            parser.error('Port 19244 is already occupied; stop the old fixture before running')
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    output = ROOT / '.local/checks' / stamp
    output.mkdir(parents=True)
    with (output / 'fixture.log').open('w') as log:
        server = subprocess.Popen([sys.executable, str(ROOT / 'Tests/mock_server.py')], cwd=ROOT, stdout=log, stderr=log)
        try:
            ready = False
            for _ in range(40):
                if server.poll() is not None:
                    raise RuntimeError('Fixture failed to start; inspect its local log')
                try:
                    with urlopen('http://127.0.0.1:19244/fixture', timeout=1) as response:
                        ready = b'Test library' in response.read()
                    if ready:
                        break
                except OSError:
                    time.sleep(0.1)
            if not ready:
                raise RuntimeError('Fixture did not become ready')
            total = 0
            failed = []
            for name in selected:
                flag, filename = SUITES[name]
                report = Path('/tmp') / filename
                started = time.time()
                try:
                    command = [str(app), flag] + ([] if args.show_ui else ['--background-checks'])
                    count = 0
                    native = name in ('native-browser', 'native-video')
                    profile_dir = native_check_profile() if native else tempfile.TemporaryDirectory(prefix='orvlet-native-check-')
                    if name == 'native-video':
                        command.append('--verify-live-video')
                    with profile_dir as profile:
                        for phase in range(4 if name == 'native-browser' else 1):
                            phase_started = time.time()
                            suffix = ['', '-restart', '-disabled', '-saved'][phase]
                            with (output / f'{name}{suffix}.log').open('w') as suite_log:
                                try:
                                    phase_flags = ['--verify-native-persistence'] if phase else []
                                    if phase >= 2: phase_flags.append('--verify-native-disabled')
                                    if phase == 3: phase_flags.append('--verify-saved-logins')
                                    subprocess.run(command + phase_flags, cwd=ROOT,
                                        env={**os.environ, 'ORVLET_NATIVE_CHECK_PROFILE': profile,
                                             **({'TMPDIR': str(Path(profile).parent)} if native else {})},
                                        stdout=suite_log, stderr=suite_log, timeout=240, check=True)
                                finally:
                                    native_log = Path(profile) / 'chromium.log'
                                    if name == 'native-browser' and native_log.is_file():
                                        shutil.copy2(native_log, output / f'chromium{suffix}.log')
                            count += verify_report(report, phase_started)
                            shutil.copy2(report, output / (Path(filename).stem + suffix + '.json'))
                    total += count
                    print(f'{name}: {count} checks passed', flush=True)
                except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
                    failed.append(name)
                    code = f', exit {error.returncode}' if isinstance(error, subprocess.CalledProcessError) else ''
                    print(f'{name}: FAILED ({type(error).__name__}{code}); continuing independent suites', flush=True)
                finally:
                    if report.is_file() and report.stat().st_mtime >= started:
                        shutil.copy2(report, output / filename)
            result = {'ok': not failed, 'passedChecks': total, 'suites': selected, 'failedSuites': failed}
            (output / 'summary.json').write_text(json.dumps(result, indent=2) + '\n')
            print(f'{"FAIL" if failed else "PASS"}: {total} checks. Local evidence: {output.relative_to(ROOT)}')
            return 1 if failed else 0
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


if __name__ == '__main__':
    if sys.argv[1:2] == ['--windows']:
        if os.name != 'nt':
            use_workspace()
        sys.exit(subprocess.call([sys.executable, str(ROOT / 'Windows/build.py'), 'check', *sys.argv[2:]]))
    if os.name == 'nt':
        sys.exit('Use python scripts/check.py --windows for the Windows desktop checks.')
    use_workspace()
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('Check run interrupted; test processes stopped.', file=sys.stderr)
        sys.exit(130)
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        print(f'Check run failed ({type(error).__name__}); inspect .local/checks for details.', file=sys.stderr)
        sys.exit(1)
