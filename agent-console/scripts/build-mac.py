from pathlib import Path
import argparse
import json
import plistlib
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'package.json').read_text())['version']
display_name = f'Agent 操作台 {version}'
parser = argparse.ArgumentParser()
parser.add_argument('--output', type=Path, default=root / '.build' / (display_name + '.app'))
parser.add_argument('--preview', action='store_true', help='Build the isolated local UI preview')
options = parser.parse_args()
destination = options.output.absolute()
identifier = 'local.linlee.agent-console.full-preview' if options.preview else 'cn.linlee.agent-console'
minimum_macos = '14.0'
if destination.suffix != '.app' or destination.is_symlink():
    parser.error('Output must be an application bundle path')
if destination.exists():
    plist = destination / 'Contents' / 'Info.plist'
    if not plist.exists() or plistlib.loads(plist.read_bytes()).get('CFBundleIdentifier') != identifier:
        parser.error('The output directory already contains an unrelated bundle')

destination.parent.mkdir(parents=True, exist_ok=True)
sources = root / 'macos' / 'Sources' / 'AgentConsole'
node = shutil.which('node')
if not node:
    parser.error('Node.js is required for the bundled demo runtime')
node = Path(node).resolve()
compiler = ['xcrun', 'swiftc', '-target', 'arm64-apple-macosx' + minimum_macos,
            '-swift-version', '5', '-module-cache-path', '/tmp/agent-console-plan-swift-cache', '-O']

if options.preview:
    compiler.append('-DWORKSHOP_DESIGN_PREVIEW')

with tempfile.TemporaryDirectory(dir=destination.parent, prefix='.agent-console-build-') as staging:
    stage = Path(staging)
    app = stage / destination.name
    contents = app / 'Contents'
    resources = contents / 'Resources' / 'Resources'
    shutil.copytree(sources / 'Resources', resources)
    demo = resources / 'demo'
    for name in ['server/demo.mjs', 'server/gateway.mjs', 'server/web-projects.mjs',
                 'shared/protocol.mjs', 'shared/runtime.mjs']:
        (demo / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / name, demo / name)
    (demo / 'bin').mkdir()
    shutil.copy2(node, demo / 'bin' / 'node')
    license_path = node.parent.parent / 'LICENSE'
    if license_path.exists():
        shutil.copy2(license_path, demo / 'bin' / 'Node-LICENSE')

    fixture = resources / 'fixture'
    shutil.copytree(root.parent / 'workshop/dist', fixture / 'workshop/dist')
    for name in ['preview/server.mjs', 'workshop/server/server.mjs',
                 'workshop/lib/workshop-fonts.mjs', 'workshop/lib/calculator-reader-static.mjs']:
        (fixture / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root.parent / name, fixture / name)

    shutil.copy2(resources / 'assets/logo/AppIcon.icns', contents / 'Resources/AppIcon.icns')

    info = {'CFBundleIdentifier': identifier, 'CFBundleName': display_name, 'CFBundleDisplayName': display_name,
            'CFBundleDevelopmentRegion': 'zh-Hans', 'CFBundleLocalizations': ['zh-Hans'],
            'CFBundleExecutable': 'AgentConsole', 'CFBundlePackageType': 'APPL', 'CFBundleIconFile': 'AppIcon',
            'CFBundleShortVersionString': version, 'CFBundleVersion': '2', 'LSMinimumSystemVersion': minimum_macos,
            'NSHighResolutionCapable': True, 'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True}}
    localized = contents / 'Resources/zh-Hans.lproj'
    localized.mkdir()
    (localized / 'InfoPlist.strings').write_text(f'"CFBundleDisplayName" = "{display_name}";\n"CFBundleName" = "{display_name}";\n')
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    helper = contents / 'Helpers' / 'AgentConsoleLogin.app' / 'Contents'
    (helper / 'MacOS').mkdir(parents=True)
    helper_info = {'CFBundleIdentifier': identifier + '.login', 'CFBundleName': '操作台身份验证', 'CFBundleDisplayName': f'操作台身份验证 {version}',
                   'CFBundleDevelopmentRegion':'zh-Hans', 'CFBundleLocalizations':['zh-Hans'], 'CFBundleShortVersionString':version,
                   'CFBundleExecutable': 'AgentConsoleLogin', 'CFBundlePackageType': 'APPL', 'CFBundleVersion': '1',
                   'LSUIElement': False, 'NSHighResolutionCapable': True, 'LSMinimumSystemVersion': minimum_macos}
    (helper / 'Info.plist').write_bytes(plistlib.dumps(helper_info))
    subprocess.run([*compiler, '-o', helper / 'MacOS/AgentConsoleLogin', root / 'macos/LoginPrompt.swift'], check=True)
    askpass = contents / 'Resources/ssh-askpass.sh'
    askpass.write_text('#!/bin/sh\nexec "$(dirname "$0")/../Helpers/AgentConsoleLogin.app/Contents/MacOS/AgentConsoleLogin" "$@"\n')
    askpass.chmod(0o755)
    (contents / 'MacOS').mkdir()
    subprocess.run([*compiler, '-parse-as-library', '-o', contents / 'MacOS/AgentConsole',
                    *sorted(sources.glob('*.swift'))], check=True)
    subprocess.run(['codesign', '--force', '--deep', '--sign', '-', app], check=True)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', app], check=True)

    previous = stage / 'previous.app'
    if destination.exists():
        destination.rename(previous)
    try:
        app.rename(destination)
    except OSError:
        if previous.exists():
            previous.rename(destination)
        raise

print(destination)
