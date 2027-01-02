#!/usr/bin/env node
/** Reproducible, offline-only UI benchmark. Run against a local fixture server.
 * The measurements are for Chromium's software renderer on the host, not
 * hardware frame rates on the user's phone. A fresh context for each run.
 */
import { chromium } from 'playwright';
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { strict as assert } from 'node:assert';

const {values}=parseArgs({options:{
  port:{type:'string',default:'4379'},out:{type:'string'},dense:{type:'boolean'},repeat:{type:'string',default:'3'},
}});
const port=Number(values.port),repeat=Number(values.repeat);
assert(Number.isInteger(port)&&port>=1024&&port<=65535&&Number.isInteger(repeat)&&repeat>0&&repeat<=10);
const local='http://127.0.0.1:'+port;
const status=await fetch(local+'/api/health',{redirect:'error'});
if(!status.ok || !(await status.json()).mock)throw Error('The local fixture server is required');
const path=values.dense?'/r/9184670298?hero=beastmaster&t=1215.7':'/r/9100904020?hero=beastmaster&t=1318.7';
const widths=[[320,620],[390,844],[1280,800]];
const driver=await chromium.launch({args:['--enable-unsafe-swiftshader']});
const report={path,chrome:driver.version(),repeat,render:'Playwright Chromium, SwiftShader, dpr=1, external requests blocked',runs:[]};

async function measure(width,height) {
  const mobile=width<500;
  const context=await driver.newContext({viewport:{width,height},deviceScaleFactor:1,hasTouch:mobile,isMobile:mobile});
  try{
    const p=await context.newPage();
    const errors=[],pending=[],api=[];
    p.setDefaultTimeout(10000);
    p.on('pageerror',e=>errors.push(String(e.message)));
    await p.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(url.origin!==local || (url.pathname.startsWith('/api/agent/') && r.request().method()!=='GET'))return r.abort();
      return r.continue();
    });
    p.on('response',r=>{
      const path=new URL(r.url()).pathname;
      if(r.ok() && path.startsWith('/api/agent/'))pending.push((async()=>{
        try {
          const data=await r.body();
          const {responseBodySize}=await r.request().sizes();
          api.push({resource:path.split('/').at(-1),segment:new URL(r.url()).searchParams.has('segment'),
            bytes:data.length,wire:responseBodySize,gz:gzipSync(data).length});
        } catch { /* An aborted window is not counted as a completed response. */ }
      })());
    });
    await p.addInitScript(()=>{
      const seen={};
      const obs=new MutationObserver(()=>{
        for(const [label,q] of Object.entries({scene:'.rd-scene',board:'.tb-seat',depth:'.rd-depth canvas'})){
          if(!seen[label] && document.querySelector(q))seen[label]=Math.round(performance.now());
        }
        if(seen.scene && seen.depth)obs.disconnect();
      });
      obs.observe(document,{childList:true,subtree:true});
      window.arrivals=seen;
      // rAF might run at 60 Hz even when the application only paints at 20.
      // Count refresh intervals with a colour clear on the visible scene
      // canvas. This records rendering work issued, not GPU completion.
      window.deskPaint=0;
      if(typeof WebGL2RenderingContext!=='undefined'){
        const gl=WebGL2RenderingContext.prototype;
        const clear=gl.clear;
        gl.clear=function(mask){
          if((mask&this.COLOR_BUFFER_BIT)!==0 && this.canvas.closest?.('.rd-depth'))window.deskPaint++;
          return clear.call(this,mask);
        };
      }
    });
    await p.goto(local+path+'&lang=zh&internal=1',{waitUntil:'domcontentloaded'});
    const scene=p.locator('.rd-scene').first();
    await scene.waitFor();
    const initialMode=await scene.getAttribute('data-mode');
    if(initialMode!=='depth')await p.locator('.rd-perspectives button').filter({hasText:'3D'}).first().click();
    await p.locator('.rd-depth canvas').first().waitFor();
    await p.waitForTimeout(600);
    const stats=await p.evaluate(async()=>{
      const frames=[],button=document.querySelector('.rd-play');
      const get=()=>document.querySelector('.rd-transport input[type=range]')?.value;
      const from=get();
      const started=performance.now();
      button.click();
      let last=started,clicked=null,paint=window.deskPaint,painted=0,since=null;
      while(last-started<2800){
        const time=await new Promise(requestAnimationFrame);
        if(clicked===null && from!==get())clicked=Math.round(time-started);
        if(time>last && time-started>200){
          since??=last;
          frames.push(time-last);
          if(window.deskPaint!==paint)painted++;
        }
        paint=window.deskPaint;
        last=time;
      }
      const to=get();
      if(button.getAttribute('aria-label')?.includes('暂停'))button.click();
      frames.sort((a,b)=>a-b);
      const at=q=>Math.round(frames[Math.max(0,Math.ceil(frames.length*q)-1)]*10)/10;
      const rs=performance.getEntriesByType('resource').filter(r=>r.name.startsWith(location.origin+'/'));
      return {...window.arrivals,from,to,clickToClockMs:clicked,
        painted,sceneHz:since!=null?Math.round(painted*1e4/(last-since))/10:null,
        frameP50:at(.5),frameP95:at(.95),frames:frames.length,over50ms:frames.filter(x=>x>50).length,
        scripts:rs.filter(r=>r.name.split('?')[0].endsWith('.js')).reduce((a,r)=>a+r.encodedBodySize,0),
        localBodies:rs.reduce((a,r)=>a+r.encodedBodySize,0),overflow:document.documentElement.scrollWidth-innerWidth};
    });
    await Promise.all(pending);
    assert.deepEqual(errors,[]);
    assert(stats.from!=null && Number(stats.to)>Number(stats.from),'Clock did not advance');
    const result={width,height,initialMode,...stats,api,apiGzip:api.reduce((n,r)=>n+r.gz,0),apiWire:api.reduce((n,r)=>n+r.wire,0)};
    console.log(JSON.stringify({...result,api:api.length}));
    return result;
  } finally {await context.close();}
}
try{
  for(let i=0;i<repeat;i++)for(const [w,h] of widths)report.runs.push(await measure(w,h));
  if(values.out)writeFileSync(values.out,JSON.stringify(report,null,2)+'\n');
}finally{await driver.close();}
