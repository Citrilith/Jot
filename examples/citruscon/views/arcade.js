// Optional canvas enhancement. The Jot view and all navigation work without it.
const hero = document.querySelector('.hero')
if (hero && !hero.querySelector('.arcade')) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (ctx) mount(hero, canvas, ctx)
}

function mount(hero, canvas, ctx) {
  const { sin, cos, PI } = Math
  const tau = 2 * PI
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const ink = '#082431'
  const cream = '#fff9ec'
  const mint = '#80f4cf'
  const lime = '#d8f462'

  // Orthographic camera. Each face has an origin and two 3D tangent vectors.
  // A face can then be painted in its own UV space, including the game screen.
  const across = [1, 0, 0], down = [0, 1, 0], away = [0, 0, -1]
  let yaw, elevation
  function project([x, y, z]) {
    return [x*cos(yaw) - z*sin(yaw), y*cos(elevation) + sin(elevation)*(x*sin(yaw) + z*cos(yaw))]
  }
  function plane(origin, u, v, paint) {
    ctx.save()
    ctx.transform(...project(u), ...project(v), ...project(origin))
    paint()
    ctx.restore()
  }
  function gradient(colors, ...points) {
    const value = ctx.createLinearGradient(...points)
    colors.forEach((color, i) => value.addColorStop(i / (colors.length - 1), color))
    return value
  }
  function slab(x, y, w, h, r, fill, stroke, width = 1) {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    paintPath(fill, stroke, width)
  }
  function paintPath(fill, stroke, width = 1) {
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke()
    }
  }
  function disc(x, y, r, fill, stroke, width) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, tau)
    paintPath(fill, stroke, width)
  }
  function polygon(points, fill, stroke, width) {
    ctx.beginPath()
    points.forEach(([x,y]) => ctx.lineTo(x,y))
    ctx.closePath()
    paintPath(fill, stroke, width)
  }
  function glow(x, y, r, color) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, color)
    g.addColorStop(1, color.slice(0,7) + '00')
    disc(x, y, r, g)
  }
  function star(x, y, r, color) {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(r, r)
    ctx.beginPath()
    ctx.moveTo(1,0)
    for (let i = 0; i < 4; i++) {
      ctx.quadraticCurveTo(0,0,0,1)
      ctx.rotate(PI/2)
    }
    paintPath(color)
    ctx.restore()
  }

  function citrus(r, color) {
    disc(0, 0, r, color, cream, r*.1)
    for (let i=0; i<8; i++) {
      ctx.rotate(PI/4)
      slab(-r*.04, 0, r*.08, r, r*.04, cream)
    }
    disc(0,0,r*.16,cream)
  }
  function coin(x, y, radius, spin, tilt, green) {
    const face = green ? ['#e7ffaf', '#56e99f','#11aca1'] : ['#fff8ab', '#ffce3b', '#ff8142']
    const rim = green ? ['#57ffc8','#077688','#13dbb7'] : ['#ffc852', '#d64916','#ff9733']
    ctx.save()
    ctx.translate(x,y)
    ctx.rotate(tilt)
    ctx.scale(radius,radius)
    glow(0,0,1.85,green ? '#89ffc363' : '#ffd44c65')
    // A beveled cylinder with a reeded edge between its two projected caps.
    const scale = Math.abs(cos(spin)), depth = .27 * sin(spin)
    const side = gradient(rim,0,-1,0,1)
    ctx.save()
    ctx.translate(-depth/2,0)
    ctx.scale(scale,1)
    disc(0,0,1,side)
    ctx.restore()
    ctx.fillStyle=side
    ctx.fillRect(-depth/2,-1,depth,2)
    for (let i=-9; i<=9; i++) {
      const a=i*.155
      ctx.fillStyle='#39161766'
      ctx.fillRect(Math.sign(depth)*scale*cos(a)-depth/2,sin(a),depth,.03)
    }
    if (scale > .01) {
      ctx.translate(depth/2,0)
      ctx.scale(scale,1)
      disc(0,0,.97, gradient(face,-.5,-1,.7,1), '#fffbab', .06)
      disc(0,0,.78, rim[1])
      citrus(.64, green ? '#74db54' : '#ff8b25')
      ctx.beginPath()
      ctx.arc(0,0,1,0,tau)
      ctx.clip()
      polygon([[-1,.2],[.3,-1],[.75,-1],[-1,.6]],'#ffffff3b')
    }
    ctx.restore()
  }

  function screen(t, jump, won) {
    slab(-60,-39,120,78,9,gradient(['#160e51','#8e398c','#ff8b5c'] ,0,-33,0,21))
    ctx.save()
    ctx.clip()
    // Miniature pixel landscape, distant sun and scrolling synthwave grid.
    for (let i=1; i<37; i++) {
      ctx.fillStyle = i % 3 ? '#fff7d98a' : mint
      ctx.fillRect(((i*37 + t*3)%121 | 0)-60,(i*i*17)%47-37,1.3,1.3)
    }
    glow(32,0,27,'#ffbe4694')
    disc(32,0,14,gradient(['#ffe165','#ff7c67'],0,-14,0,10))
    for(let i=0; i<4; i++) slab(17,1+i*3,30,1,0,'#ee6f69')
    for (let i=-60; i<60; i+=3) {
      const y = 4 + Math.round(sin(i/17)*5 + sin(i/6)*4 + sin(i)/2)*1.3
      slab(i,y,3.2,24,0,'#4f3383')
      slab(i,y+6-sin(i*.1)*6,3.2,17,0,'#1a244f')
    }
    slab(-60,16,120,24,0,'#20225c')
    for(let x=-160;x<=160;x+=20) polygon([[x*.18,16],[x,39],[x+1,39]], '#6cebdac9')
    for(let i=0;i<5;i++) slab(-60,16+((i+t*1.25)%5)**2,120,.52,0,'#8ffffdbb')
    slab(-60,15,120,1,0,mint)
    ctx.fillStyle = '#050736b5'
    ctx.beginPath()
    ctx.ellipse(-4,24,18-jump*5,3,0,0,tau)
    ctx.fill()
    // The convention mascot jumps for tokens when the cabinet is activated.
    ctx.save()
    ctx.translate(-5, 2 - jump*17)
    ctx.rotate(.06*sin(3*t) - .18*jump)
    const sprite = [
      '         ggGG ', '      bggGGG  ', '      bGG      ',
      '    oooooo    ', '  ooyyyyyyoo  ', ' oywwyyyyyyyo ',
      ' oywyyyyyyyyo ', 'oyyybbyyybbyyo', 'oyyybbyyybbyyo',
      'oypyyyyyyyyopo', ' oyyoybbbbyoo ', ' ooyyyeeeeooo ',
      '  ooeooooooo  ', '    eeeeee    ', '   bb    bb   ',
    ]
    const palette = {o:'#ff8f1c',y:'#ffdb32',w:'#fffecd',b:'#241641',p:'#ff5b46',e:'#fc5231',g:'#8ef132',G:'#24bc7f'}
    sprite.forEach((line,y) => {
      for (let x=0;x<line.length;x++) {
        const color = palette[line[x]]
        if (!color) continue
        ctx.fillStyle=color
        ctx.fillRect((x-7)*2.45,(y-7)*2.45,2.72,2.72)
      }
    })
    ctx.restore()
    star(-34,-11+sin(t)*2,5,cream)
    star(16,2+cos(t)*2,3.2,lime)
    ctx.font='900 8px ui-monospace, monospace'
    ctx.textAlign='left'
    ctx.fillStyle=lime
    ctx.fillText('1UP', -52,-28)
    ctx.textAlign='right'
    ctx.fillStyle=cream
    ctx.fillText(String(score).padStart(5,'0'),51,-28)
    if(won) {
      ctx.fillStyle=lime
      ctx.font='900 12px ui-monospace, monospace'
      ctx.fillText('+100',47,-12)
    }
    slab(-60,-39,120,78,9,gradient(['#ffffff3f','#ffffff00','#ffffff08'],0,-39,0,-14))
    for(let y=-39;y<40;y+=2) slab(-60,y,120,.5,0,'#11143436')
    polygon([[-60,-39],[-30,-39],[-51,39],[-60,39]],'#ffffff16')
    ctx.restore()
    slab(-60,-39,120,78,9,null,'#54efe4',1.3)
  }

  // The rails follow the bent profile of the hood, screen and control deck.
  const profile = [[-50,-106],[50,-106],[50,125],[44,131],[-24,131],
    [-32,123],[-32,60],[-80,56],[-82,42],[-42,26],[-25,-68],[-50,-71]]
  function rail(x) {
    for (let i=0; i<profile.length; i++) {
      const [z,y]=profile[i], [z2,y2] = profile[(i+1)%profile.length]
      if ((z2-z)*sin(elevation) < (y2-y)*cos(yaw)*cos(elevation)) continue
      plane([x,y,-z],across,[0,y2-y,z-z2],()=>{
        slab(0,0,9,1,0,y-y2 > 4 ?
          gradient(['#ffb659','#ff602e','#db3914'],0,0,9,0) : '#ffd284')
        slab(0,0,1.4,1,0,'#ffdf99')
      })
    }
    plane([x+9,0,0],away,down,()=>{
      polygon(profile,gradient(['#ffab45','#ff6638','#c84a21','#ff9257'],-20,-92,15,120),'#ffbc52',2)
      if (x<0) return
      ctx.save()
      ctx.clip()
      for (const [i, color] of ['#fff595','#ff6833','#ffad43',ink].entries()) {
        polygon([[-75,79+i*11],[70,-44+i*11],[70,-34+i*11],[-75,89+i*11]],color)
      }
      polygon([[-64,43],[-37,-106],[46,-106],[-13,134],[-43,134]],'#fff7bc1c')
      ctx.translate(8,-10)
      ctx.rotate(-.33)
      disc(0,0,34,ink,cream,1)
      citrus(26,'#ff921e')
      ctx.restore()
      star(18,-65,12,cream)
      star(-10,-52,6,'#fffd9d')
      for(let i=0; i<5; i++) slab(-6,81+i*6,34,3.4,1.7,'#5c200e','#fe986a',.8)
      for(const v of [[-39,-91],[30,-91],[31,116],[-15,116]]) {
        disc(...v,3.5,'#773820')
        disc(v[0],v[1]-1,2,'#ffc38f')
      }
    })
  }

  function marquee() {
    plane([0,-106,50],across,away,()=>{
      slab(-72,0,144,100,2,gradient(['#ffad4a','#ff7b24','#ffd780'],0,0,0,100),'#fff7ac',1)
      slab(-65,20,130,66,8,'#984318')
      for(let i=0; i<13; i++) slab(-60+i*9.5,27,6,48,2,'#401d19','#f4993c',.6)
    })
    plane([0,-106,50],across,down,()=>{
      slab(-73,0,146,36,2,gradient(['#ffcb77','#fe6232','#da2e24'],0,0,0,36),'#ffcf79')
      slab(-70,3,140,30,6,'#a93e0e')
      slab(-68,4,136,27,5,gradient(['#fcfff3','#fff7a4','#f8cb43'],0,3,0,30),cream)
      ctx.textAlign='center'
      ctx.font='italic 1000 21px "Arial Black", system-ui, sans-serif'
      ctx.letterSpacing='-.9px'
      ctx.fillStyle='#ff8e30'
      ctx.fillText('CitrusCon',0,26,105)
      ctx.fillStyle=ink
      ctx.fillText('CitrusCon',0,24,105)
      star(-59,17,5,'#f95319')
      star(59,17,5,'#f95319')
    })
  }
  function body(t, jump, won) {
    plane([0,33,32],across,down,()=>{
      slab(-74,0,148,101,1,gradient(['#102432','#162b39','#2c4554'],0,27,0,100))
      slab(-69,25,138,74,4,null,'#35525a')
      for(const x of [-58,38]) {
        for(let i=0;i<5;i++) slab(x+i*4,40,2,24,1,'#081a23')
      }
      slab(-24,35,48,53,4,'#0b1825','#527784',1.5)
      for (const x of [-19,1]) {
        slab(x,40,18,24,3,'#c84b21','#ffab36',1)
        slab(x+2,42,14,16,2,'#ff8e16')
        slab(x+5,44,8,13,2,ink)
        slab(x+7,46,4,9,2,'#101326')
        slab(x+2,68,14,14,2,'#202636','#364f4c')
      }
    })
    plane([0,-22,33],across,[0,1,.186],()=>{
      slab(-74,-50,148,100,2,gradient(['#021622','#306573','#10343c'],-48,-58,21,63))
      slab(-68,-46,136,92,10,'#0f2134','#459081',.9)
      slab(-63,-42,126,84,10,'#0e1431')
      screen(t, jump, won)
    })
    marquee()
  }

  function controls(t, jump) {
    plane([0,42,82],across,down,()=>{
      slab(-73,0,146,14,2,gradient(['#5e7a84','#1b314a','#051428'],0,0,0,13))
      slab(-70,2,140,3,1,mint,'#aeffd8')
      for(let i=0; i<4; i++) slab(-18+10*i,8,5,2,1,'#447075')
    })
    const slope = [0,.4,1]
    plane([0,26,42],across,slope,()=>{
      slab(-73,0,146,40,0,gradient(['#123444','#407985','#193444'],0,0,0,40),'#7cc5af',1)
      for (let i=0; i<5; i++) slab(-18,10+i*5,15,1.5,.75,mint)
      disc(-42,21,15,'#0c2a37',mint,1.5)
      disc(-42,21,9,ink,'#3e7070',2)
    })
    for(const [x,z,fill,shadow] of [[24,10,lime,'#9aaf13'],[50,10,'#ff765e','#a61926'],[13,28,'#83e4fc','#107ab5'],[39,28,mint,'#07997f']]) {
      const y=26+z*.4
      plane([x,y,42+z],across,slope,()=>{
        disc(0,0,10,'#0d2034')
        disc(0,0,7,shadow)
      })
      const press=jump && x===39 ? 1 : 4
      const [px,py]=project([x,y,42+z])
      slab(px-7,py-press,14,press,0,shadow)
      plane([x,y-press,42+z],across,slope,()=>{
        disc(0,0,7,fill,cream,.8)
        slab(-4,-4,5,1.6,1,cream)
      })
    }

    const [x,y] = project([-42,34,63])
    const ballX=x-3+Math.sin(t*2)*1.8-jump*7, ballY=y-20
    ctx.lineCap='round'
    ctx.beginPath()
    ctx.moveTo(x,y)
    ctx.lineTo(ballX,ballY)
    paintPath(null,ink,6)
    paintPath(null,'#dde8f3',3.7)
    disc(ballX,ballY+2,10,'#730d25')
    const glass = ctx.createRadialGradient(ballX-3,ballY-4,1,ballX,ballY,11)
    glass.addColorStop(0,'#fff0c0')
    glass.addColorStop(.32,'#ff6135')
    glass.addColorStop(.7,'#ec3130')
    glass.addColorStop(1,'#941837')
    disc(ballX,ballY,10,glass,'#ffaf83',1)
    disc(ballX-3,ballY-5,2.1,cream)
  }

  let score = 0, time = 0, pulseUntil = 0, paused = false
  let targetX = 0, targetY = 0, offsetX = 0, offsetY = 0
  function draw() {
    const t = motion.matches ? 0 : time
    const won = time < pulseUntil
    const pulse = won && !motion.matches && !paused ? (1 - pulseUntil + t) : 0
    const jump = pulse < .65 ? sin(pulse * PI / .65) : 0
    ctx.setTransform(canvas.width/620,0,0,canvas.height/260,0,0)
    ctx.clearRect(0,0,620,260)
    ctx.lineJoin='round'
    ctx.save()
    ctx.translate(341,143 + sin(t*1.5)*3)
    glow(-20,0,162,'#1cdedf78')
    glow(66,0,155,'#fcbd5f4a')
    ctx.rotate(-.17 + sin(t*.96)*.025 + offsetX*.055)
    yaw = .53 + .052*sin(t*.94) - offsetX*.27
    elevation = .23 - offsetY*.115
    rail(-81)
    body(t,jump,won)
    controls(t,jump)
    rail(72)
    ctx.restore()

    // Coins tumble around their local axis, then drift with the pointer.
    const flip = pulse ? tau*(1 - (1-pulse)**3) : 0
    coin(171 + 11*sin(t) - offsetX*14, 134 + 10*cos(t*1.47) - 25*jump - offsetY*12, 34,
      .62+.25*sin(t*1.6)+flip,-.47,true)
    coin(489 - 7*sin(t*1.12) - offsetX*12, 74 + 9*sin(t*1.27) - 19*jump - offsetY*14, 27,
      -.73+.28*sin(t*1.9)-flip, .4,false)
    const flecks = [[154,69,7],[218,103,4],[488,132,6],[206,216,9],[518,194,12],[370,13,5],[553,71,6],[116,165,5]]
    flecks.forEach(([x,y,r],i) => {
      star(x + offsetX*6,y + 4*sin(t*1.6+i),r*(.87+.23*cos(t*2.3+i)),[cream,mint,lime][i%3])
    })
    if(pulse) {
      for (let i=0; i<14; i++) {
        const angle = i*tau/14
        const radius=45+150*pulse
        star(308+cos(angle)*radius,128+sin(angle)*radius,9*sin(PI*pulse),[cream,mint,lime][i%3])
      }
    }
  }

  canvas.className = 'arcade'
  canvas.setAttribute('role','button')
  canvas.setAttribute('aria-label','Play the CitrusCon arcade machine')
  canvas.tabIndex = 0
  const pause = document.createElement('button')
  pause.type = 'button'
  pause.className = 'pause'
  hero.append(canvas, pause)
  try { paused = sessionStorage.getItem('citruscon.arcade.paused') === 'true' } catch {}
  function syncPause() {
    pause.hidden = motion.matches
    pause.classList.toggle('resume', paused)
    pause.title = paused ? 'Resume arcade animation' : 'Pause arcade animation'
    pause.setAttribute('aria-label', pause.title)
  }
  syncPause()
  pause.addEventListener('click', () => {
    paused = !paused
    pulseUntil = 0
    try { sessionStorage.setItem('citruscon.arcade.paused', String(paused)) } catch {}
    syncPause()
    update()
  })
  let frame = 0, previous = 0, visible = true
  function tick(now) {
    frame = 0
    if (!visible || document.hidden) return
    const dt = previous ? (now - previous)/1000 : .033
    const interacting = time < pulseUntil || Math.abs(targetX-offsetX) + Math.abs(targetY-offsetY) > .01
    if (motion.matches || paused || dt >= (interacting ? 1/65 : 1/32)) {
      if (pause.hidden !== motion.matches) syncPause()
      previous = now
      if(!paused && !motion.matches) time += Math.min(.1,dt)
      const ease = motion.matches ? 1 : paused ? 0 : 1-Math.exp(-10*dt)
      offsetX += ((motion.matches ? 0 : targetX) - offsetX)*ease
      offsetY += ((motion.matches ? 0 : targetY) - offsetY)*ease
      draw()
      if (!hero.classList.contains('ready')) hero.classList.add('ready')
    }
    if (!motion.matches && !paused) frame = requestAnimationFrame(tick)
  }
  function update() {
    cancelAnimationFrame(frame)
    previous = 0
    frame = requestAnimationFrame(tick)
  }
  function play() {
    score = (score+100)%100000
    pulseUntil = paused || motion.matches ? 0 : time + 1
    canvas.setAttribute('aria-label','Play the CitrusCon arcade machine. Score ' + score)
    update()
  }
  canvas.addEventListener('click', play)
  canvas.addEventListener('keydown',e => {
    if(e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if(!e.repeat) play()
    }
  })
  hero.addEventListener('pointermove',e => {
    if(paused || motion.matches || e.pointerType === 'touch') return
    const b = canvas.getBoundingClientRect()
    targetX = Math.max(-1, Math.min(1, (e.clientX - b.left) / b.width * 2 - 1))
    targetY = Math.max(-1, Math.min(1, (e.clientY - b.top) / b.height * 2 - 1))
  })
  hero.addEventListener('pointerleave',()=>{ targetX = targetY = 0 })
  motion.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  new IntersectionObserver(([entry])=>{
    visible = entry.isIntersecting
    update()
  }).observe(canvas)
  new ResizeObserver(([entry])=>{
    const w = Math.ceil(entry.contentRect.width * Math.min(devicePixelRatio,3))
    if (!w) return
    canvas.width=w
    canvas.height=Math.round(w * 260/620)
    update()
  }).observe(canvas)
}
