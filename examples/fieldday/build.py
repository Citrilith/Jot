"""Compile Fieldday with JotKit, then embed the optional poster, icons and layout."""
import argparse
import base64
import os
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parent
args = argparse.ArgumentParser(description=__doc__)
args.add_argument('--pack-only', action='store_true')
args.add_argument('--offline', action='store_true')
opts = args.parse_args()
if not opts.pack_only:
    jot = os.getenv('JOT') or shutil.which('jot')
    if not jot or Path(jot).resolve() == Path('/usr/bin/jot'):
        raise SystemExit('Set JOT to the Jot 0.6 CLI.')
    subprocess.run([jot,'build','main.jot','--target','web','--release','--persist','-o','build/compiled'] +
                   (['--offline'] if opts.offline else []), cwd=root, check=True)

def svg(data):
    return 'data:image/svg+xml;base64,' + base64.b64encode(data).decode()

assets = {p.stem:svg(p.read_bytes()) for p in (root/'art').glob('*.svg')}
icons = {
    "pin":'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/>',
    "day":'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 15h3"/>',
    "ticket":'<path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4ZM15 5v3m0 3v2m0 3v3"/>',
    "desk":'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    "arrow":'<path d="M4 12h16m-7-7 7 7-7 7"/>',
    "people":'<circle cx="9" cy="7.5" r="3.5"/><path d="M2 20v-1a7 6 0 0 1 14 0v1m0-16a3.6 3.6 0 0 1 0 7m2 3a6 6 0 0 1 4 6"/>',
    "check":'<path d="m4 12 5 5 11-11"/>'
}
for name, path in icons.items():
    assets[name] = svg(('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>').encode())
variables = ':root{' + ''.join(f'--fd-{k}:url("{v}");' for k,v in assets.items()) + '}'
page = (root/'build/compiled/index.html').read_text()
assert page.count('</head>') == 1
css = (root/'host/screen.css').read_text()
host = (root/'host/focus.js').read_text()
head = f'<link rel="icon" href="{assets["mark"]}"><style>{variables}\n{css}</style><script>{host}</script>'
(root/'index.html').write_text(page.replace('</head>',head+'</head>',1))
print('Built Fieldday/index.html')
