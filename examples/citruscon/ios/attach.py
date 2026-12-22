"""Add the CitrusCon option to an unsigned generated Fieldday simulator or device project."""
import argparse
import json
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
cfg.update(storage='citruscon',title='CitrusCon',symbol='gamecontroller.fill',
    headline='CitrusCon',subtitle='SEATTLE   /   AUG 21–22, 2027',
    detail='Your Citrilith Games fan weekend. Explore the Guild Faire, save sessions and reserve demo seats.',
    accounts=[a for a in cfg['accounts'] if a['id'] in ('rowan','mira') and not a['organizer']])
assert len(cfg['accounts'])==2
cfg['serverViews'].update(actions=['book','cancel','find'], inputs=['search'],
    selectionParts=['zones','schedule'],
    tabBar=dict(part='tabs', icons={
        '/desk': 'calendar',
        '/desk?page=plan': 'bookmark.fill',
        '/desk?page=tickets': 'ticket.fill',
        '/desk?page=map': 'map.fill',
        '/desk?page=expo': 'storefront.fill',
    }, shortcuts={'/desk?page=guide':'book.closed'}))
nav.update(title='CitrusCon',root='Schedule',menuTitle='Convention',replace=['back','schedule','deck','categories'],menu=[])
(args.host/'JotEvents.json').write_text(json.dumps([dict(config=cfg,navigation=nav)],indent=2)+'\n')
