"""Compile Fieldday with JotKit, then embed the optional poster, icons and layout."""
import argparse
from artwork import assets, variables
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

page = (root/'build/compiled/index.html').read_text()
assert page.count('</head>') == 1
css = (root/'host/screen.css').read_text()
host = (root/'host/focus.js').read_text()
head = f'<link rel="icon" href="{assets["mark"]}"><style>{variables}\n{css}</style><script>{host}</script>'
(root/'index.html').write_text(page.replace('</head>',head+'</head>',1))
print('Built Fieldday/index.html')
