// Run with Node and Sharp. The directory is the source of vendor identities.
// This generator derives both floor plans, directions and exact tap rectangles.
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')
const catalog = require('./views/expo.json')
const output = name => path.join(__dirname, 'views', name)
const ink = '#2c393b', cream = '#fff3cc', gold = '#fac66b', bronze = '#995835'
const brand = '#153d44'
const serif = 'Georgia,Times New Roman,serif'
const sans = 'Arial,Helvetica,sans-serif'
let lines = []
const emit = s => lines.push(s)
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;')
function label(x,y,s,value,color = ink,font = sans,spacing = 0,attr = '') {
  emit(`<text x="${x}" y="${y}" fill="${color}" font-family="${font}" text-anchor="middle" font-weight="700" font-size="${s}" letter-spacing="${spacing}" ${attr}>${esc(value)}</text>`)
}
const style = (fill,stroke,w) => `fill="${fill}" stroke="${stroke}" stroke-width="${w}"`
function stroke(d,color=ink,w=2,fill='none',attr='') {
  emit(`<path d="${d}" ${style(fill,color,w)} ${attr}/>`)
}
function rect(x,y,w,h,fill,border='none',line=1,r=0) {
  emit(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ${style(fill,border,line)}/>`)
}
function circle(x,y,r,fill,border='none',line=1) {
  emit(`<circle cx="${x}" cy="${y}" r="${r}" ${style(fill,border,line)}/>`)
}
function group(x,y,fn,angle=0,scale=1) {
  emit(`<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">`)
  fn()
  emit('</g>')
}
function use(id,x,y,scale=1,angle=0) {
  emit(`<use xlink:href="#${id}" transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})"/>`)
}
function gradient(id,...colors) {
  emit(`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">`)
  colors.forEach((color,i) => emit(`<stop offset="${(i/(colors.length-1)).toFixed(3)}" stop-color="${color}"/>`))
  emit('</linearGradient>')
}
function star(x,y,r=9,color=gold) {
  group(x,y,()=>stroke('M0-1L.25-.25 1 0 .25 .25 0 1-.25 .25-1 0-.25-.25Z','none',0,color),0,r)
}
function compass(x,y,r) {
  group(x,y,()=>{
    circle(0,0,51,'url(#metal)',ink,2)
    circle(0,0,46,cream,bronze,2)
    for(let a=0;a<360;a+=10) group(0,0,()=>stroke('M0-45V-41',bronze,1.4),a)
    for(let a=0;a<360;a+=45) group(0,0,()=>{
      stroke('M-7 0L0-41 7 0Z',ink,1.5,brand)
      stroke('M0 0V-40L7 0Z','none',0,gold)
    },a,a%90?.67:1)
    circle(0,0,8,bronze,cream,2)
  },0,r/52)
}
function backdrop(alley) {
  const sky = alley ? ['#7280a5','#ffb99c','#ffdfa4'] : ['#72bab6','#efe0b0','#fff4ce']
  emit('<defs>')
  gradient('horizon',...sky)
  gradient('rock','#be975f','#795234','#3e4d45')
  gradient('door','#338883','#134243')
  gradient('metal','#ffe998','#bd7a3d','#fbe5a1')
  gradient('tide',alley?'#664764':'#174849',alley?'#a15d5c':'#338b80',sky[1])
  gradient('paper','#f3d593','#fff2cc','#ffebbc','#f0d18e')
  gradient('skin','#fff7db','#f4d692')
  emit(scenery())
  emit('<pattern id="tiles" patternUnits="userSpaceOnUse" width="48" height="48">')
  stroke('M24 0L48 24 24 48 0 24Z','#ebc888',.9)
  circle(24,0,1.8,'#deb579')
  emit('</pattern></defs>')
  rect(0,0,1200,1440,'url(#tide)')
  rect(0,0,1200,206,'url(#horizon)')
  for(let i=0;i<30;i++){
    // Nested contour lines frame the plan.
    stroke(`M0 ${254+i*38}q45-48 90 0M1200 ${284+i*38}q-45-48-90 0`,cream,1.6,'none','opacity=".42"')
  }
  for(let i=0;i<19;i++) {
    const x=i*68-8, y=104+(i*17)%63
    stroke(`M${x-87} 226 L${x} ${y} ${x+89} 226Z`,'#43565d',1.5,alley?'#ad7680':'#709083')
    stroke(`M${x} ${y}l-9 52 20 24-7 22 69 14Z`,'none',0,alley?'#734f69':'#415854')
    stroke(`M${x} ${y}l-32 45 21-12 5 9 12-12 21 10Z`,'none',0,cream)
  }
  for(let i=0;i<32;i++) {
    const x=22+i*38
    use('fir',x,215+(i*23)%17,.7+(i*17%14)/16)
  }
  for(let i=0;i<6;i++) {
    const x=126+i*186, y=106+(i*41)%58
    use('cloud',x,y,.85)
    use('bird',x+34,y-62,.4)
  }
  use('spireland',alley?925:272,141,.68)
  use('skyship',alley?273:925,116,.86,-11)
  for(const side of [-1,1]) {
    for(let i=0;i<9;i++) {
      const x=600+side*(402+18*i)
      use('fir',x,1421-i%3*6,1+(i*5%7)/5)
    }
  }
  use('cloud',324,1424,1.6)
  use('cloud',905,1418,1.4)
  use('rocklet',292,1369,.74)
  use('rocklet',947,1356,.9)
  for(let i=0;i<4;i++) rect(5+i*4,5+i*4,1190-i*8,1430-i*8,'none',[brand,'#d39a52',cream,ink][i],i===0?10:4,10)
  for(const x of [19,1181]) for(const y of [19,1421]) {
    circle(x,y,13,brand,gold,2)
    star(x,y)
  }
  group(114,102,()=>{
    stroke('M-60-73H60V34Q54 63 0 85Q-54 63-60 34Z',ink,4,'url(#metal)')
    stroke('M-53-66H53V30Q48 59 0 76Q-48 59-53 30Z',cream,2,brand)
    label(0,-33,19,'LEVEL',gold,sans,2)
    label(0,34,74,alley?'4':'3',cream,serif)
    star(0,56,7)
  })
  compass(1090,110,58)
  label(1090,48,26,'N',ink,serif)
  const title=alley?'Artist Alley':'Expo Hall'
  rect(392,36,416,44,brand,ink,4,15)
  rect(396,40,408,36,'none',gold,1.5,11)
  for(const x of [415,785]) star(x,58,10)
  label(600,65,19,'AETHERVALE GUILD FAIRE',cream,serif,1.3)
  for(const [y,color,w] of [[159,bronze,11],[156,cream,10],[156,brand,0]])
    label(600,y,83,title,color,serif,-3,`stroke-width="${w}" stroke="${color}"`)
}

// Architectural elements and service points stay aligned across both floors.
function service(x,y,w,name,icon) {
  group(x,y,()=>{
    rect(-w/2,-43,w,86,'url(#skin)',bronze,2,12)
    circle(0,-11,24,brand,bronze,2)
    group(0,-11,()=>stroke(icon,cream,3))
    label(0,34,19,name,brand)
  })
}
function artistFloor(colors) {
  const shell='M115 192H1085L1135 242V1260L1068 1327H132L65 1260V242Z'
  group(0,13,()=>stroke(shell,ink,13,'#956238'))
  stroke(shell,brand,18,'url(#paper)')
  stroke(shell,gold,9,'url(#tiles)')
  stroke(shell,bronze,3)
  for(const x of [89,1111]) {
    for(const y of [366,665,965,1176]) {
      rect(x-15,y-15,30,30,bronze,ink,2,3)
      rect(x-10,y-10,20,20,'url(#skin)',cream,2,2)
      star(x,y,9,bronze)
    }
  }
  service(181,278,145,'Café','M-13-5H8V4Q8 14-2 14H-4Q-13 14-13 4ZM8-3Q24-3 8 7M-7-10q-4-2 0-6M1-10q-4-2 0-6')
  service(338,278,146,'Sketch lounge','M-15-6H15V-1H-15ZM-10 0V12M10 0V12M-15-13H-6')
  service(866,278,142,'Water','M0-16C-6-6-11-3-11 3A11 11 0 0 0 11 3Q11-3 0-16ZM-5 2Q-6 7 1 8')
  service(1021,278,142,'Restrooms','M0-16V16M-15 3L-14-4H-6L-5 3M-12 0V13M-8 0V13M5 7L9-5H12L16 7ZM10 7V14M-10-10v-1M10-10v-1')
  rect(437,205,326,48,brand,bronze,3,6)
  label(600,237,24,'Guild Gallery',cream,serif)
  for(const x of [455,745]) star(x,229)
  for(let i=0;i<7;i++) group(461+i*46,282,()=>{
    rect(-19,-21,38,44,'url(#metal)',bronze,2)
    const hue=colors[i%2]
    rect(-14,-16,28,34,hue[0],ink)
    if(i%2===0) {
      circle(5,-7,4,gold)
      stroke('M-13 14L-5-7 2 5 7-2 13 14Z','none',0,hue[2])
      stroke('M-9 2L-5-7 0 2-5 0Z','none',0,cream)
    } else {
      star(0,1,11,gold)
      circle(0,1,7,'none',cream,1.2)
    }
  })
  for(const x of [600,170,1030]) for(const y of [342,1178]) {
    stroke(`M${x-45} ${y}H${x+45}`,bronze,2,'none','stroke-dasharray="2,6"')
  }
  const districts=['Inkspire Court','Emberforge']
  for(const [i,x] of [333,867].entries()) group(x,391,()=>{
    stroke('M-201-25H201L220 0 201 25H-201L-220 0Z',ink,3,colors[i][0])
    stroke('M-198-20H198L213 0 198 20H-198L-213 0Z',gold,1.4)
    label(0,11,31,districts[i],cream,serif)
    for(const n of [-191,191]) star(n,0,10)
  })
  for(const [x,y] of [[199,1249],[1001,1249]]) {
    service(x,y,150,x<600?'Lifts':'Stairs',x<600?'M-8 14V-12M-15-5L-8-12-1-5M8-12V14M1 7L8 14 15 7':'M-15 12H-7V4H1V-4H9V-12H16')
  }
  service(391,1249,142,'Info desk','M-5-2H0V12M-5 12H5M0-11v2')
  service(809,1249,142,'First aid','M-5-15H5V-5H15V5H5V15H-5V5H-15V-5H-5Z')
  for(const x of [512,688]) {
    rect(x-12,1195,24,112,brand,bronze,3,5)
    for(const y of [1214,1251,1288]) star(x,y,9)
  }
  stroke('M600 1306V1214M571 1243L600 1214 629 1243',brand,12)
  stroke('M600 1306V1214M571 1243L600 1214 629 1243',gold,3)
  stroke('M369 1355H831L850 1380 831 1405H369L350 1380Z',brand,5,'url(#skin)')
  label(600,1390,29,'South lobby entrance',brand,serif)
  for(const x of [393,807]) star(x,1380,11,bronze)
  for(const x of [561,639]) stroke(`M${x} 374V1160`,bronze,1.8,'none','opacity=".68" stroke-dasharray="2,9"')
  for(const y of [399,1137]) for(const off of [-8,6]) stroke(`M585 ${y+off}l15-10 15 10`,bronze,4)
  for(const x of [176,1024]) for(const y of [206,1311]) {
    stroke(`M${x-44} ${y}h88`,bronze,3)
    star(x,y,7,bronze)
  }
}
function cross(name,y) {
  for(const x of [333,867]) group(x,y,()=>{
    for(const dir of [-1,1]) group(0,0,()=>{
      stroke('M112 0H208',bronze,1.8,'none','stroke-dasharray="4,7"')
      star(112,0,6,bronze)
    },dir<0?180:0)
    label(0,6,18,name,'#774222',serif,.4)
  })
}
function booth(p,x,y,w,h,lane,render) {
  Object.assign(p,{x,y,w,h,directions:lane})
  emit(`<g id="booth-${p.id}" data-footprint="${x} ${y} ${w} ${h}">`)
  group(x,y,render)
  emit('</g>')
}

// Two staggered halls connect via a covered bridge. The outline and the
// rectangles share a 1200 x 1440 artboard with the building overview.
function exhibitionFloor() {
  const shell='M60 278H160V213H300V185H765V218H864L930 284V423H1008V660H912V690H686V792H1140V1098H1100V1186H1150V1288H997V1320H764L735 1350H485L460 1320H140V1174H178V948H224V792H510V690H60Z'
  // Separate the bright walkable surface from the illustrated margins.
  rect(27,247,1146,1053,'#edead5','none',0,24)
  for(let i=0;i<19;i++){
    stroke(`M28 ${520+i*20}q80-80 160-43t151-25t165 0t230-28t158-10t280-38`,'#dbd7bb',1.3)
  }
  group(0,6,()=>stroke(shell,'#889b8f',8,'#889b8f'))
  stroke(shell,'#152934',9,'#fffefa')
  const north='#165b50',south='#333663'
  function banner(x,y,title,ids,color) {
    rect(x-81,y-49,162,108,color,'none',0,3)
    label(x,y-18,26,title[0],cream,serif)
    label(x,y+9,26,title[1],cream,serif)
    label(x,y+36,11.5,ids,gold,sans,0)
  }
  banner(1056,329,['Willow','Market'],'100 · 300–500 · 900–1300',north)
  banner(121,857,['Skyward','Quay'],'200 · 600–800 · 1400–1800',south)
  label(1070,411,17,'NORTH HALL',north,sans,1)
  label(115,936,17,'SOUTH HALL',south,sans,1)
  for(const x of [511,685]) {
    rect(x-4,695,8,96,'#466e70',ink,1)
    for(const y of [702,742,782]) circle(x,y,5,gold,ink,2)
  }
  label(598,735,22,'Lantern',brand,serif)
  label(598,761,22,'Bridge',brand,serif)
  for(const x of [536,660]) for(const y of [727,744,761]) stroke(`M${x-6} ${y}l6-6 6 6`,brand,2.5)
  // Distinct cover colors and ID underlines serve as a key across the bridge.
  for(const [x,name,fill] of [[73,'Exhibitors','#c9d6d5'],[279,'Indie hub','#b7e4cc'],[741,'Food & drink','#f7b991'],[973,'Games','#cbd9ed']]) {
    rect(x,727,33,27,fill,ink,1.3)
    label(x+103,747,18,name,ink)
  }
  // Lantern Bridge side panels mark the two destinations.
  for(const x of [58,1031]){
    const y=x===58?1089:573
    group(x,y,()=>{
      for(let i=0;i<5;i++)stroke(`M-15 ${-67+i*28}q30-18 60 0t60 0`, '#d1ceb7',1.8)
      star(46,0,24,'#cbc9b4')
    })
  }
  // Demo theatre and north services.
  rect(79,299,194,105,'#183945')
  label(176,332,24,'Demo stage',cream,serif)
  for(let i=0;i<12;i++) for(let j=0;j<3;j++) {
    rect(90+i*14+(i>5?9:0),348+j*16,9,11,'#93c9bf','none',0,2)
  }
  rect(177,229,106,49,'#dfecf4')
  label(230,248,14,'Refill',ink)
  label(230,266,14,'station',ink)
  rect(782,238,70,39,'#e9dfea')
  label(817,261,12,'Toilets')
  rect(786,434,203,36,'#dce5dc')
  label(887,457,17,'Demo check-in')
  label(524,287,16,'NORTH ROW',north,sans,2)
  label(524,383,16,'INDIE HUB',north,sans,2)
  label(247,485,13,'LAUREL WALK',north,sans,1)
  label(273,677,15,'WILLOW MARKET',north,sans,2)
  label(788,677,14,'MAKER ROW',north,sans,1)
  // South hall, off the main flow of visitors.
  rect(919,813,202,123,'#cbd9ed')
  label(1020,841,20,'Play tables',ink)
  for(let i=0;i<5;i++) for(let j=0;j<2;j++){
    const x=930+i*37,y=863+j*36
    rect(x,y,31,15,'#819eba')
    for(const offset of [7,23]) for(const dy of [-4,19]) circle(x+offset,y+dy,3,'#486a89')
  }
  rect(919,950,202,71,'#f7b991')
  label(1020,980,23,'Food court',ink,serif)
  label(1020,1004,13,'NOODLES  /  TACOS',ink)
  rect(919,1026,202,37,'#f7b991')
  label(1020,1051,17,'Café',ink)
  label(660,966,14,'KITE WALK',south,sans,2)
  label(660,1110,14,'WIND ROW',south,sans,2)
  label(308,1199,14,'SOUTH ROW',south,sans,2)
  // Lobby and secondary entrances. Furniture is fixed, not a booth target.
  rect(163,1211,960,66,'#f2f2e9')
  for(const [x,name,icon,col] of [
    [198,'Lifts','M-8 14V-12M-15-5L-8-12-1-5M8-12V14M1 7L8 14 15 7',north],
    [391,'Info desk','M-5-2H0V12M-5 12H5M0-11v2',brand],
    [810,'First aid','M-5-15H5V-5H15V5H5V15H-5V5H-15V-5H-5Z','#b23c28'],
    [1001,'Stairs','M-15 12H-7V4H1V-4H9V-12H16',north]
  ]) {
    circle(x,1236,22,col)
    group(x,1236,()=>stroke(icon,'white',3))
    label(x,1280,18,name)
  }
  rect(276,1223,53,41,'white',ink,2)
  for(let i=0;i<10;i++) stroke(`M${279+i*5} 1223v41`,ink,1.6)
  rect(872,1223,80,41,'#e9dfea')
  label(912,1248,14,'Toilets')
  // Follow the through aisle from the south doors to each cross aisle.
  stroke('M549 1186V959H436V803H589V784','#558d7c',2,'none','stroke-dasharray="3,6"')
  for(const y of [977,1109]) stroke(`M543 ${y}l6-6 6 6`,north,2.3)
  label(600,1302,22,'SOUTH LOBBY',ink,sans,1)
  for(const y of [1203,1226,1249]) stroke(`M528 ${y+9}l22-16 22 16`,north,7)
  stroke('M490 1349H730','#fffefa',13)
  label(600,1345,20,'ENTRANCE',north,sans,2)
  rect(386,1370,428,36,brand,cream,2,9)
  label(600,1394,17,'AETHERVALE   /   CITRUSCON 2027',cream,serif,1.1)
}

// Use distinct marks for the largest demo stands. All type stays inside
// the hit region so the selected outline never highlights a neighbor.
function anchor(id,w,h) {
  if(id==='101'){
    rect(0,0,w,h,'#134c3c')
    group(w/2,38,()=>{
      stroke('M0-10Q-21-21-26 0T0 22Q26 26 26 0T0-10Z','none',0,'#ffc154')
      stroke('M0-10Q-3-32 21-28Q18-12 0-10Z','none',0,'#aff993')
      rect(-14,-2,28,14,'#134c3c','none',0,5)
      for(const x of [-6,6]) circle(x,5,3,cream)
    })
    label(w/2,94,31,'ORCHARD',cream,serif,-.8)
    label(w/2,115,17,'ARCADE','#b3f9ab',sans,4)
    label(w/2,151,31,id,'white')
  } else if(id==='201'){
    rect(0,0,w,h,'#303769')
    group(w/2,31,()=>{
      stroke('M-34 1H36L20 15H-15Z','none',0,gold)
      stroke('M-4-24V-3H-27ZM2-19V-3H22Z','none',0,'#faffff')
      for(const y of [20,26]) stroke(`M-30 ${y}q8 3 15 0t15 0t15 0t15 0`,'#85d5fe',2)
    })
    label(w/2,90,32,'Keel & Cloud',cream,serif,-1)
    label(w/2,126,32,id,'white')
  } else if(id==='108'){
    rect(0,0,w,h,'#eec65d')
    for(let i=0;i<5;i++) {
      const height=[21,32,48,35,23][i]
      rect(w/2-32+i*14,39-height/2,8,height,ink,'none',0,4)
    }
    label(w/2,89,25,'SIGNAL',ink,sans,-1)
    label(w/2,110,21,'GROVE',ink,sans,2)
    label(w/2,149,32,id)
  } else {
    rect(0,0,w,h,'#a9e1dd')
    group(w/2,29,()=>{
      stroke('M0-19L5-6 19 0 5 6 0 19-5 6-19 0-5-6Z',brand,2,cream)
      circle(0,0,13,'none',brand,1.5)
    })
    label(w/2,74,25,'Starboard',brand,serif,-1)
    label(w/2,93,14,'ATELIER',brand,sans,2)
    label(w/2,126,27,id,brand)
  }
}

function wrap(name,limit) {
  let words=[name]
  if(name.length>limit && name.includes(' ')) {
    let cost=Infinity
    for(let i=0;i<name.length;i++) if(name[i]===' '){
      const pair=[name.slice(0,i),name.slice(i+1)]
      const longest=Math.max(...pair.map(s=>s.length))
      if(longest<cost){ words=pair; cost=longest }
    }
  }
  return words
}
function stand(p,w,h) {
  if(['101','108','201','202'].includes(p.id)) return anchor(p.id,w,h)
  const series=Math.floor(Number(p.id)/100)
  const feature=['111','109','212','209'].includes(p.id)
  const color=feature?'#ffe09b':[4,12].includes(series)?'#c3ebd9':[5,13].includes(series)?'#f4dec2':series<3?'#d4e1e4':'#dde5e1'
  rect(0,0,w,h,color)
  rect(0,h-3,w,3,p.district==='Willow Market'?'#288a73':'#4a6d9c')
  // Balance short and long names over one or two lines.
  const name=p.name.toUpperCase()
  const words=wrap(name,w/8)
  const size=Math.floor(Math.min(20,(h-5)/(words.length+1.58),
        (w-3)/(.73*Math.max(...words.map(s=>s.length))))*10)/10
  const number=Math.min(Math.round(h*.375),Math.floor((w-3)/(.58*p.id.length)),32)
  const baseline=(h-4-words.length*size-number)/2
  words.forEach((line,i)=>label(w/2,Math.round(baseline+size*(i+.94)),size,line,'#16282e'))
  label(w/2,Math.round(baseline+words.length*size+number),number,p.id,'#132833')
}

function expos(booths) {
  exhibitionFloor()
  const places=new Map()
  function place(id,x,y,w,h,note) {
    assert(!places.has(id))
    places.set(id,[x,y,w,h,note])
  }
  place(101,384,490,208,162,'Orchard Arcade is the green pavilion just left of the bridge.')
  place(108,620,490,158,162,'Signal Grove is the gold pavilion just right of the bridge.')
  for(let i=0;i<6;i++) {
    const col=i%3,row=Math.floor(i/3)
    place(102+i,80+col*95,490+row*83,92,79,
      `West of Orchard Arcade, look in the ${row?'south':'north'} row, ${col+1} from the left.`)
  }
  place(109,780,298,133,55,'North of the demo check-in desk, take the end stand facing the toilets.')
  place(110,780,356,133,56,'Look opposite the demo check-in desk at the east end of the indie hub.')
  place(111,80,418,95,51,'Find the left booth below the demo stage.')
  place(112,178,418,95,51,'Find the right booth below the demo stage.')
  place(201,452,812,247,135,'The navy sail marks the pavilion at the foot of Lantern Bridge.')
  place(202,726,812,171,135,'Look between Keel & Cloud and the play tables on Kite Walk.')
  for(let i=0;i<9;i++){
    const col=i%3,row=Math.floor(i/3)
    place(203+i,[194,296,381][col],970+row*43,[75,82,82][col],40,
      `The ${['north','central','south'][row]} tier of the west bay, ${['against the outer wall','on the left of the island','on the right of the island'][col]}.`)
  }
  place(212,922,1080,160,96,'Look below the café beside the east stairs.')
  // Back-to-back publisher tables and indie kiosks share an aisle number.
  // Each aisle has 12 stands. The four stacked rows are two islands.
  for(const [zone,walk,series] of [
    ['north','North Row',[3,9,10,11]],
    ['indie','the indie hub',[4,12]],
    ['maker','Maker Row',[5,13]],
    ['west','the west pavilion',[6,14]],
    ['kite','Kite Walk',[7,15,16,17]],
    ['south','South Row',[8,18]]
  ]) {
    const columns=zone==='maker'||zone==='west'?6:12
    for(const [index,seriesId] of series.entries()) for(let i=0;i<12;i++){
      const id=seriesId*100+i+1
      const col=i%columns,row=index*(12/columns)+Math.floor(i/columns)
      const pos=`At ${walk}, count ${col+1} from the left in row ${row+1} from the north.`
      const island=Math.floor(row/2)
      switch(zone){
        case 'north': place(id,313+col*36,199+row*35+island*26,35,33,pos); break
        case 'indie': place(id,313+col*36,391+row*40,35,38,pos); break
        case 'maker': place(id,801+col*32,490+row*38+island*13,31,36,pos); break
        case 'west': place(id,241+col*31,810+row*32+island*13,30,30,pos); break
        case 'kite': place(id,478+col*32+(col>=2?37:0),974+row*28+island*10,31,27,pos); break
        case 'south': place(id,197+col*55+(col>=6?43:0),1121+row*31,53,30,pos); break
      }
    }
  }
  for(const p of booths) {
    const [x,y,w,h,note]=places.get(+p.id)
    const north=y<690
    assert.equal(p.district,north?'Willow Market':'Skyward Quay')
    const intro=north?'Cross Lantern Bridge into Willow Market.':'Enter Skyward Quay from the south lobby.'
    booth(p,x,y,w,h,`Level 3 · ${intro} ${note}`,()=>stand(p,w,h))
  }
}
function artists(booths,colors) {
  const lanes=['the Guild Gallery','Quill Walk','Pine Lane','Ember Way','Lantern Walk','Inkwell Row','the south lobby']
  for(let i=1;i<6;i++) cross(lanes[i],432+i*121)
  compass(600,432+4*121,44)
  group(600,646,()=>label(0,7,19,'Gallery Walk',bronze,serif,2),-90)
  // The original 01–10 tables flank Gallery Walk. Two additional banks
  // keep their district assignments and extend the floor to the outer walls.
  const banks=[ [11,114],[1,352],[6,650],[16,888] ]
  for(const [start,x] of banks) {
    const name=v=>String(v).padStart(2,'0')
    label(x+99,440,16,`${name(start)} – ${name(start+4)}`,brand,sans,1)
    for(let pair=0;pair<6;pair++) {
      const y=450+121*pair
      rect(x-2,y-2,202,90,ink,bronze,1.4,4)
      for(let j=0;j<5;j++) rect(x+40*j+13,y+40,12,6,cream,bronze,1,2)
    }
  }
  for(const p of booths) {
    const row=p.id.charCodeAt(0)-65, index=Number(p.id.slice(1))
    const [start,left]=banks.find(([first])=>index>=first&&index<first+5)
    const east=left>600
    const [dark,tint,deep]=colors[Number(east)]
    const x=left+(index-start)*40
    const pair=Math.floor(row/2), top=row%2===0
    const y=450+121*pair+(top?0:47)
    const position=east?index-start+1:start+5-index
    const lane=lanes[pair+(top?0:1)]
    const bank=start>10?'outer':'inner'
    const side=east?'right':'left'
    assert.equal(p.district,east?'Emberforge':'Inkspire Court')
    const note=`Level 4 · Artist Alley. Take Gallery Walk to row ${p.id[0]} facing ${lane}. Turn ${side} into ${p.district}. In the ${bank} bank, count ${position} from the edge nearest Gallery Walk.`
    booth(p,x,y,38,39,note,()=>{
      rect(0,0,38,39,tint,dark,1,1)
      rect(0,top?0:36,38,3,deep)
      label(19,top?18:15,16,p.id,dark,sans,-.5)
      const words=wrap(p.name,7)
      const size=Math.min(7.3,36/(.7*Math.max(...words.map(s=>s.length))))
      words.forEach((line,i)=>label(19,(top?27:24)+i*7.5+(words.length===1?3:0),size,line,dark))
    })
  }
}

async function draw(alley) {
  const name=alley?'Artist Alley':'Expo Hall', file=alley?'alley':'atlas'
  const booths=catalog.filter(p=>p.zone===name)
  assert.equal(booths.length,alley?240:216)
  const colors = [
    ['#124b52','#e5f2d3','#50a897'], ['#793528','#ffe1a6','#da7341']
  ]
  lines=[]
  emit('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 1440" width="1200" height="1440" stroke-linejoin="round" stroke-linecap="round" role="img" aria-labelledby="title desc">')
  emit(`<title id="title">${name} · Level ${alley?4:3} · AetherVale Guild Faire</title>`)
  emit(`<desc id="desc">Fictional CitrusCon floor plan. Enter from the south lobby. ${alley?'Rows A to L. Inkspire Court on the left has tables 01–05 and 11–15. Emberforge on the right has 06–10 and 16–20.':'Skyward Quay has aisles 200, 600–800 and 1400–1800. Cross Lantern Bridge to Willow Market for aisles 100, 300–500 and 900–1300.'}</desc>`)
  backdrop(alley)
  if(alley) { artistFloor(colors); artists(booths,colors) }
  else expos(booths)
  emit('</svg>')
  for(const [i,p] of booths.entries()){
    assert(p.x>=0 && p.y>=0 && p.w>0 && p.h>0 && p.x+p.w<=1200 && p.y+p.h<=1440)
    for (const q of booths.slice(0,i))
      assert(p.x+p.w<=q.x || q.x+q.w<=p.x || p.y+p.h<=q.y || q.y+q.h<=p.y, p.id+' overlaps '+q.id)
  }
  const vector=lines.join('\n')+'\n'
  const png=await sharp(Buffer.from(vector),{density:144}).png({palette:true,colours:256,dither:0}).toBuffer()
  assert(png.length<4194304)
  writeFileSync(output(file+'.svg'),vector)
  writeFileSync(output(file+'.png'),png)
  console.log(file,booths.length,'booths',png.length,'bytes')
}
async function main() {
  assert.equal(new Set(catalog.map(p=>p.id)).size,456)
  await draw(false)
  if(!process.argv.includes('--expo')) await draw(true)
  writeFileSync(output('expo.json'),JSON.stringify(catalog,null,2)+'\n')
}
main().catch(error => {console.error(error); process.exitCode=1})

// Reuse the original Guild Faire floating citadel, ship and landscape details.
function scenery() {
  return `<g id="fir">
<path d="M-9 3Q0 6 15 1" fill="none" stroke="#433931" stroke-width="1.4"/>
<path d="M-1 2L-2 -6 -16 -3 -9 -12 -14 -10 -7 -21 -11 -19 -4 -29 -7 -28 0 -45 7 -29 5 -30 12 -19 8 -20 14 -10 10 -11 16 -3 2 -6 1 2Z" fill="#568070" stroke="#324d45" stroke-width="1.4"/>
<path d="M0 -43L0 -4 -15 -3 -9 -12 -13 -10 -7 -21 -10 -19 -4 -29 -7 -28Z" fill="#324d45"/>
<path d="M1 -8L9 -6M1 -13L10 -10M2 -17L7 -15M2 -23L8 -20M2 -29L5 -26" fill="none" stroke="#bfca86" stroke-width="1.6"/>
</g>
<g id="cloud">
<path d="M-95 4Q-64 -3 -47 -13C-52 -36 -33 -42 -20 -38C-16 -64 28 -66 36 -28Q52 -37 61 -20Q90 -19 88 -9L124 -2 64 -1 74 5Z" fill="#ffefc0" stroke="#99875b" stroke-width="1.4"/>
<path d="M-79 6L80 6M-50 11H25M38 11H65M-13 16H7M-32 -13Q-29 -31 -9 -26Q-14 -40 -1 -46M33 -10Q39 -18 48 -14" fill="none" stroke="#b19563" stroke-width="1.6"/>
</g>
<g id="bird">
<path d="M-21 -8Q-7 -11 0 -4Q9 -14 21 -8Q11 -9 0 3Q-8 -8 -21 -8Z" fill="#433931"/>
</g>
<g id="rocklet">
<path d="M-34 -3L-30 9 -20 12 -15 32 -8 24 -1 42 7 29 14 30 20 15 26 17 32 -6Z" fill="url(#rock)" stroke="#433931" stroke-width="2"/>
<path d="M-31 0L-20 11 -16 26 -15 5 -9 24 -14 2 -4 22 0 35 -2 2 4 4 8 24 12 26 11 2 18 12 23 -1Z" fill="#655339"/>
<path d="M-34 -4L-20 -11 19 -9 34 -4 26 1 16 1 12 5 1 0 -12 3 -19 0 -28 2Z" fill="#819853" stroke="#433931" stroke-width="1.8"/>
<path d="M-21 -3L-5 -5 14 -3 23 -4" fill="none" stroke="#e0cf80" stroke-width="2"/>
</g>
<g id="spire">
<path d="M-11 0L-10 -63Q0 -67 10 -63L12 0Z" fill="#f9dfac" stroke="#433931" stroke-width="2"/>
<path d="M2 -62L10 -58 10 -1 2 -1Z" fill="#ca985e"/>
<path d="M-14 -56V-66H14V-56L11 -51H-11Z" fill="#f5c477" stroke="#433931" stroke-width="2"/>
<path d="M-18 -65L-8 -80 0 -107 8 -80 18 -65Z" fill="#438480" stroke="#433931" stroke-width="2"/>
<path d="M0 -105L3 -72 15 -65 7 -82Z" fill="#215353"/>
<path d="M0 -107L0 -119L20 -113 0 -109Z" fill="#ac4a2f" stroke="#433931" stroke-width="1.6"/>
<path d="M-12 -58H12M-5 -51V0M1 -42V-33M1 -23V-13" fill="none" stroke="#433931" stroke-width="2.2"/>
</g>
<g id="tower">
<path d="M-29 0V-51H28V0Z" fill="#d9a766" stroke="#433931" stroke-width="2"/>
<path d="M0 -50V0H-28V-50" fill="#fff1c6"/>
<path d="M-33 -52L-20 -75 22 -75 34 -52Z" fill="#af4d2d" stroke="#433931" stroke-width="2"/>
<path d="M-30 -54L-17 -72 8 -72 -1 -54Z" fill="#e57d36"/>
<path d="M-22 -42V-31M-10 -42V-31M3 -42V-31M16 -42V-31" fill="none" stroke="#433931" stroke-width="4"/>
<path d="M-14 0V-17Q-4 -29 5 -17V0Z" fill="#433931"/>
</g>
<g id="spireland">
<use xlink:href="#rocklet" transform="translate(0 0) rotate(0) scale(2.5)" />
<use xlink:href="#spire" transform="translate(3 -22) rotate(0) scale(1.18)" />
<use xlink:href="#spire" transform="translate(45 -12) rotate(0) scale(0.94)" />
<use xlink:href="#spire" transform="translate(-38 -8) rotate(0) scale(0.81)" />
<use xlink:href="#tower" transform="translate(0 -5) rotate(0) scale(0.94)" />
<use xlink:href="#spire" transform="translate(-27 -1) rotate(0) scale(0.65)" />
<use xlink:href="#spire" transform="translate(30 -1) rotate(0) scale(0.53)" />
<use xlink:href="#fir" transform="translate(-64 -4) rotate(0) scale(0.7)" />
<use xlink:href="#fir" transform="translate(-50 0) rotate(0) scale(0.56)" />
<use xlink:href="#fir" transform="translate(58 -5) rotate(0) scale(0.65)" />
<path d="M-66 5Q-46 8 -36 5T-6 5T22 6T49 5T73 3" fill="none" stroke="#78924c" stroke-width="5"/>
<path d="M43 6L43 33Q46 68 32 90L52 89Q45 76 51 39L51 6Z" fill="#97d3c7"/>
<path d="M43 8Q46 36 42 57M50 8Q47 42 48 58" fill="none" stroke="#fff2cf" stroke-width="1.8"/>
</g>
<g id="skyship">
<path d="M-74 -35L-102 -63 -94 -35 -102 -8 -74 -26 68 -24Z" fill="#9d6237" stroke="#433931" stroke-width="2"/>
<path d="M-66 -32L-54 -60Q-14 -85 34 -66Q71 -52 76 -32Q51 7 -14 2Q-65 -4 -66 -32Z" fill="#e1a35a" stroke="#433931" stroke-width="2"/>
<path d="M-65 -32Q-31 -91 76 -32Q-18 -51 -65 -32M-65 -32Q-1 -18 76 -32Q12 14 -65 -32Z" fill="#c76030" stroke="#433931" stroke-width="1.5"/>
<path d="M-66 -31L77 -32M-42 -64Q-62 -31 -43 -5M-28 -69Q-49 -32 -27 0M35 -66Q55 -34 35 -4M48 -59Q68 -32 48 -9" fill="none" stroke="#433931" stroke-width="2"/>
<path d="M-54 -12L-24 19M-15 1L-14 21M25 -1L14 21M52 -12L22 19" fill="none" stroke="#433931" stroke-width="1.8"/>
<path d="M-36 13H37L15 32H-21Z" fill="#215353" stroke="#433931" stroke-width="2"/>
<path d="M-30 18L28 18M-22 24H21" fill="none" stroke="#d59849" stroke-width="3"/>
<circle cx="-2" cy="-32" r="22" fill="url(#door)" stroke="#433931" stroke-width="2"/>
<path d="M-2 -52 2 -36 18 -32 2 -28 -2 -12 -6 -28 -22 -32 -6 -36Z" fill="#fff2cf"/>
</g>`
}
