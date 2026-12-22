"""Add the CitrusCon option to an unsigned generated Fieldday simulator or device project."""
import argparse
import json
import os
import shutil
from pathlib import Path
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument('host', type=Path, help="JotHost directory or staging simulator .app")
parser.add_argument('--port', type=int)
args = parser.parse_args()
cfg = json.loads((args.host/'JotWire.json').read_text())
nav = json.loads((args.host/'JotNavigation.json').read_text())
assert cfg['screen'] == 'fieldday' and cfg['serverViews']['root']=='/desk'
if cfg['transport']=='https-v1':
    origin = urlsplit(cfg['origin'])
    assert origin.scheme=='https' and origin.port
    cfg['origin'] = origin._replace(netloc=origin.netloc.rsplit(':',1)[0]+':'+str(args.port or 48444)).geturl()
else:
    assert cfg['transport']=='loopback-demo-v1'
    cfg.update(port=args.port or 4389,portVariable='CITRUSCON_PORT')
cfg.update(appearance='lagoon',storage='citruscon',title='CitrusCon',symbol='gamecontroller.fill',
    headline='CitrusCon',subtitle='SEATTLE   /   AUG 21–22, 2027',
    detail='Build your weekend, reserve seats and explore five floors of games and art.',
    accounts=[a for a in cfg['accounts'] if a['id'] in ('rowan','mira') and not a['organizer']])
assert len(cfg['accounts'])==2
cfg['serverViews'].update(actions=['book','cancel','find'], inputs=['search'],
    selectionParts=['zones','schedule','halls'],
    tabBar=dict(part='tabs', sectionParts=['halls'], icons={
        '/desk': 'calendar',
        '/desk?page=plan': 'bookmark.fill',
        '/desk?page=tickets': 'ticket.fill',
        '/desk?page=map': 'map.fill',
        '/desk?page=expo': 'storefront.fill',
    }, shortcuts={'/desk?page=guide':'book.closed'}))
# Only copied into the private build. The Jot repository carries no font binaries.
folder = os.environ.get("CITRUSCON_FONTS")
families = {face: "Citrilith" + face + "Alpha12-Roman"
            for face in ("Text", "Orbit", "Sprint", "ValeDisplay")}
# Preflight the entire set before writing. A host may already contain other
# projects' assets. Never delete files or silently ship a prior private build.
cfg.pop("typefaces", None)
copies = []
for name in families.values():
    dest = args.host / (name + ".ttf")
    if dest.is_symlink() or (dest.exists() and not folder):
        parser.error(f"Use a clean staging directory. Found {dest.name}")
    if folder:
        source = Path(folder) / dest.name
        if not source.is_file():
            parser.error("CITRUSCON_FONTS is missing " + dest.name)
        if dest.exists():
            if not dest.is_file() or source.read_bytes() != dest.read_bytes():
                parser.error(f"Use a clean staging directory. Found a different {dest.name}")
        else:
            copies.append((source, dest))
if folder:
    for source, dest in copies:
        shutil.copyfile(source, dest)
    cfg["typefaces"] = {
        "body": families["Text"], "heading": families["Sprint"],
        "control": families["Sprint"], "brand": families["Orbit"],
        "part.wordmark": families["Orbit"], "part.vendorName": families["ValeDisplay"],
    }

nav.update(title='Schedule',root='Schedule',menuTitle='Convention',replace=['back','schedule','deck','categories','halls'],menu=[])
(args.host/'JotEvents.json').write_text(json.dumps([dict(config=cfg,navigation=nav)],indent=2)+'\n')
