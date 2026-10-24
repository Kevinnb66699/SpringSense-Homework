/** Runs in a separate origin and a sandboxed frame, without the application's preload. */
export const playerHtml = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#host{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}canvas,iframe{border:0;width:100%;height:100%}</style></head><body><div id="host"></div><script src="./engine.js"></script><script src="./player.js"></script></body></html>`
export const playerScript = `
let scene, source, busy = false, pending;
const notify = (type, value) => parent.postMessage({springWallpaper:true,type,value}, '*');
const report = error => notify('error', String(error && error.message || error).slice(0,500));
async function configure(data) {
  pending = data;
  if (busy) return;
  busy = true;
  try {
    while (pending) {
      const d = pending; pending = null;
      if (source !== d.id) {
        if (scene) scene.destroy({releasePkgCache:true});
        const base = 'sswallpaper://' + d.id + '/';
        scene = WebWallGL.createScene(document.getElementById('host'), {fit:d.fit, fps:d.fps, volume:d.volume, renderDpr:devicePixelRatio*d.quality/100, properties:d.values});
        scene.on('error', report);
        const src = d.kind === 'web' ? {
          key:base, project:()=>fetch(base+'project.json').then(r=>r.json()),
          webEntry:async()=>({url:base+d.entry.split('/').map(encodeURIComponent).join('/')}),
          scenePkg:async()=>{throw Error('Web project has no scene package')}
        } : WebWallGL.httpSource(base);
        await scene.load(src);
        source = d.id;
        notify('ready', source);
      }
      scene.setFit(d.fit); scene.setFps(d.fps); scene.setRenderDpr(devicePixelRatio*d.quality/100);
      scene.setVolume(d.volume); scene.setProperties(d.values);
      if(d.paused) scene.pause(); else scene.resume();
    }
  } catch(e) { source = undefined; report(e); } finally { busy = false; }
}
addEventListener('message', e => {
  if(e.source !== parent || !e.data || e.data.springWallpaper !== true) return;
  const d = e.data;
  if(d.type === 'configure' && /^[a-f0-9-]{36}$/.test(d.id) && ['scene','web'].includes(d.kind)) configure(d);
  if(d.type === 'pointer' && scene) scene.pushPointer(d.x,d.y,d.buttons||0,0);
  if(d.type === 'leave' && scene) scene.pointerLeave();
});
addEventListener('unhandledrejection', e=>report(e.reason));
addEventListener('beforeunload', ()=>scene && scene.destroy({releasePkgCache:true}));
notify('listening', true);
`
