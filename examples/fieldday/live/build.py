"""Build the JotWire preview and serve it only on the loopback interface."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root.parent))
from artwork import variables, assets

def write_worker(public, modules, scripts):
    # Use the current build graph. A previous build can leave obsolete
    # modules in public/, and session data never belongs in this list.
    files = ['index.html', 'index.css', 'focus.js', 'fieldday.wasm', *scripts]
    files.extend('host/' + name for name in sorted(modules))
    assets = {}
    for file in files:
        digest = hashlib.sha256((public/file).read_bytes()).digest()
        path = '/' if file == 'index.html' else '/' + file
        assets[path] = 'sha256-' + base64.b64encode(digest).decode()
    source = (root/'offline-worker.js').read_text().replace('__ASSETS__',json.dumps(assets))
    version = hashlib.sha256(source.encode()).hexdigest()
    (public/'offline-worker.js').write_text(source.replace('__VERSION__',version))


def build(offline=False):
    out = root/'build'
    public = out/'public'
    public.mkdir(parents=True,exist_ok=True)
    jot = os.getenv('JOT') or shutil.which('jot')
    if not jot or Path(jot).resolve() == Path('/usr/bin/jot'):
        raise SystemExit('Set JOT to the Jot 0.6 CLI.')
    kit = Path(os.getenv('JOTKIT_ROOT', root.parents[2]/'jotkit')).resolve()
    flags = ['--offline'] if offline else []
    subprocess.run([jot,'check','main.jot','--ux','--deny-warnings'],cwd=root,check=True)
    subprocess.run([jot,'build','main.jot','--target','rust','-o','build/screen',*flags],cwd=root,check=True)
    shutil.copyfile(root/'group.rs',out/'group.rs')
    shutil.copyfile(root/'policy.rs',out/'policy.rs')
    # Compile against the same checkout as the Swift and browser adapters.
    # A previously installed CLI can carry an older runtime in screen/.
    runtime = os.path.relpath(kit/'runtime', out)
    manifest = (root/'group.toml').read_text().replace('"@runtime@"',json.dumps(runtime,ensure_ascii=False))
    (out/'Cargo.toml').write_text(manifest)
    shutil.copyfile(kit/'Cargo.lock',out/'Cargo.lock')

    def cargo(cwd, name, *args):
        result = subprocess.run(['cargo','build',*flags,*args,'--message-format=json-render-diagnostics'],
                                cwd=cwd,stdout=subprocess.PIPE,text=True,check=True)
        for raw in result.stdout.splitlines():
            row = json.loads(raw)
            if row.get('reason') == 'compiler-artifact' and row['target']['name'] == name:
                return Path(row.get('executable') or next(f for f in row['filenames'] if f.endswith('.wasm')))
        raise RuntimeError('Missing build product for '+name)

    wasm = cargo(out, 'fieldday_group', '--release','--target','wasm32-unknown-unknown')
    shutil.copyfile(wasm,public/'fieldday.wasm')
    server = cargo(root/'server','fieldday-server','--locked')
    copy = out/'fieldday-server'
    shutil.copy2(server, copy.with_suffix('.tmp'))
    copy.with_suffix('.tmp').replace(copy)
    # Copy just the host modules reachable from these entry points.
    host = public/'host'
    host.mkdir(exist_ok=True)
    seen = set()
    def module(name):
        if name in seen: return
        seen.add(name)
        code = (kit/'host'/name).read_text()
        (host/name).write_text(code)
        for group in re.findall(r"""(?:from\s*|import\s*\(?\s*)['"]\./([\w-]+\.mjs)['"]""",code):
            module(group)
    for name in ('dom.mjs','wire.mjs','wasm.mjs','wire-queue.mjs','wire-session.mjs'):
        module(name)
    font = base64.b64encode((kit/'citrilith/inter.woff2').read_bytes()).decode()
    license_text = (kit/'citrilith/inter-license.txt').read_text()
    style = f"""/* {license_text} */
@font-face{{font-family:Inter;src:url("data:font/woff2;base64,{font}") format("woff2");font-weight:400 800;font-display:swap}}
*{{box-sizing:border-box}}{variables}
"""
    for sheet in [kit/'citrilith/tokens.css',kit/'host/theme.css',root.parent/'host/screen.css',root/'client.css']:
        style += sheet.read_text() + '\n'
    (public/'index.css').write_text(style)
    (public/'index.html').write_text((root/'shell.html').read_text().replace('FIELD_ICON',assets['mark']))
    scripts = ['client.mjs']
    if (root/'draft.mjs').is_file():
        scripts.append('draft.mjs')
    for name in scripts:
        shutil.copyfile(root/name,public/name)
    shutil.copyfile(root.parent/'host/focus.js',public/'focus.js')
    write_worker(public, seen, scripts)
    return copy, public

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true',help='Use cached build dependencies')
    parser.add_argument('--serve',action='store_true')
    parser.add_argument('--port',type=int,default=4386)
    parser.add_argument('--data',type=Path,default=root/'data/fieldday.json')
    args = parser.parse_args()
    server, site = build(args.offline)
    print('Built', site, flush=True)
    if args.serve:
        args.data.parent.mkdir(parents=True,exist_ok=True)
        os.execv(server, [str(server),'--port',str(args.port),'--site',str(site),'--data',str(args.data.resolve())])
