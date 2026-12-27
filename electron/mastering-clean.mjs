// Clean-up before loudness mastering: AI artifact reduction on the mix and de-essing on the vocal (the song's
// separated vocal, so cymbals and hats keep their air) (engines/mastering_clean.py, run by the
// Stem runtime's Python, which every install has: numpy, scipy, soundfile). The mastering window keeps one worker
// with the decoded song so knob changes only redo the maps; the mastering job runs the same code once on the
// whole song. Every file lives in a work folder under the app's temporary folder or the job folder and is passed by
// an ASCII name relative to it.
import {spawn} from 'node:child_process';import {mkdir,rm,access,writeFile} from 'node:fs/promises';import {randomUUID} from 'node:crypto';import {createInterface} from 'node:readline';import path from 'node:path';

export const DEESS_BANDS=[3500,5000,7000,10000,14000];
export const cleanDefaults=Object.freeze({clean:{enabled:true,auto:true,haze:0.5,grain:0.5,flap:0.5,loHz:4500},deess:{enabled:true,auto:true,sensitivity:0.5,bands:[0.35,0.55,0.55,0.4,0.25]}});
const unit=(value,name)=>{const n=Number(value);if(!Number.isFinite(n)||n<0||n>1)throw new Error(`${name} 값이 올바르지 않습니다.`);return Math.round(n*100)/100;};
/** Cleans and checks the clean-up part of mastering options (missing parts take the defaults). */
export function validateCleanOptions(value={}){
  const c=value.clean??cleanDefaults.clean,d=value.deess??cleanDefaults.deess;
  if(typeof c!=='object'||typeof d!=='object'||!c||!d)throw new Error('정리 설정이 올바르지 않습니다.');
  const loHz=Number(c.loHz??4500);if(!Number.isFinite(loHz)||loHz<2000||loHz>10000)throw new Error('AI 아티팩트 처리 시작 주파수는 2~10 kHz 사이여야 합니다.');
  const bands=d.bands??cleanDefaults.deess.bands;if(!Array.isArray(bands)||bands.length!==DEESS_BANDS.length)throw new Error('디에싱 대역 설정이 올바르지 않습니다.');
  return {clean:{enabled:!!c.enabled,auto:!!c.auto,haze:unit(c.haze??0.5,'노이즈 플로어'),grain:unit(c.grain??0.5,'뮤지컬 노이즈'),flap:unit(c.flap??0.5,'대역 플러터'),loHz:Math.round(loHz)},
    deess:{enabled:!!d.enabled,auto:!!d.auto,sensitivity:unit(d.sensitivity??0.5,'디에싱 민감도'),bands:bands.map((v,i)=>unit(v,`디에싱 ${DEESS_BANDS[i]/1000} kHz`))}};
}
export const cleanActive=options=>!!(options?.clean?.enabled||options?.deess?.enabled);
export const cleanScript=engineDirectory=>path.join(engineDirectory,'mastering_clean.py');
const exists=async file=>{try{await access(file);return true;}catch{return false;}};
export async function cleanAvailability(settings){
  if(!settings?.stemPython||!await exists(settings.stemPython))return {available:false,reason:'AI 아티팩트 저감과 디에싱은 음악 엔진 설치 후 사용할 수 있습니다 (Stem 실행 환경 필요).'};
  return {available:true};
}
export function runPython(exe,args,options){return run(exe,args,options);}
function run(exe,args,{cwd,signal,onLine=()=>{}}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(new Error('작업이 취소되었습니다.'));
    const child=spawn(exe,args,{cwd,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'}});let tail='';
    const stop=()=>{if(child.pid){const k=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});k.on('error',()=>child.kill());}};
    signal?.addEventListener('abort',stop,{once:true});
    createInterface({input:child.stdout}).on('line',onLine);child.stderr.on('data',d=>{tail=(tail+d).slice(-3000);});
    child.on('error',error=>{signal?.removeEventListener('abort',stop);reject(error);});
    child.on('close',code=>{signal?.removeEventListener('abort',stop);if(signal?.aborted)reject(new Error('작업이 취소되었습니다.'));else if(code)reject(new Error(`${path.basename(exe)} 실패 (${code}): ${tail.trim().split(/\r?\n/).slice(-2).join(' ')}`));else resolve();});
  });
}
/** Decodes any input to 32-bit float WAV next to the work (FFmpeg handles every import format and non-ASCII paths). */
export const decodeForClean=(ffmpegPath,source,cwd,name,signal,extra=[])=>run(ffmpegPath,['-hide_banner','-nostdin','-y','-i',source,'-map','0:a:0','-vn',...extra,'-c:a','pcm_f32le',name],{cwd,signal});

/** Mastering job step: cleans the whole song; returns the cleaned file and what was done. */
export async function cleanForMastering({source,vocalPath,workDir,options,settings,engineDirectory,ffmpegPath},{signal,onProgress=()=>{},log=()=>{}}={}){
  await mkdir(workDir,{recursive:true});
  onProgress({stage:'AI 아티팩트 저감·디에싱 준비 중',progress:2});
  await decodeForClean(ffmpegPath,source,workDir,'clean-in.wav',signal);
  // De-essing only ever touches the vocal: without this song's vocal it is left out, never run on the whole mix.
  let deess=options.deess;
  if(deess.enabled&&!vocalPath){deess={...deess,enabled:false};log('디에싱에 쓸 보컬이 없어 디에싱 없이 진행합니다.');}
  if(deess.enabled)await decodeForClean(ffmpegPath,vocalPath,workDir,'clean-vocal.wav',signal);
  await writeFile(path.join(workDir,'clean-params.json'),JSON.stringify({clean:options.clean,deess,...(deess.enabled?{vocal:'clean-vocal.wav'}:{})}));
  let result=null;
  await run(settings.stemPython,[cleanScript(engineDirectory),'process','clean-in.wav','clean-out.wav','clean-params.json'],{cwd:workDir,signal,onLine:line=>{
    let event;try{event=JSON.parse(line);}catch{log(line);return;}
    if(event.result)result=event.result;
    if(Number.isFinite(event.progress))onProgress({stage:'AI 아티팩트 저감·디에싱 중',progress:Math.round(5+event.progress*35)});
  }});
  if(!result)throw new Error('AI 아티팩트 저감 결과를 받지 못했습니다.');
  await rm(path.join(workDir,'clean-in.wav'),{force:true});await rm(path.join(workDir,'clean-vocal.wav'),{force:true});
  log(`정리 완료: 아티팩트 평균 ${result.stats.artifact.meanDb} dB, 디에싱 최대 ${result.stats.deess.maxDb} dB`);
  return {audioPath:path.join(workDir,'clean-out.wav'),params:result.params,stats:result.stats};
}

/** The mastering window's worker: one at a time, closed with the window. */
export class CleanSession{
  constructor({settings,engineDirectory,ffmpegPath,tempRoot,log=()=>{},onStage=()=>{}}){
    Object.assign(this,{settings,engineDirectory,ffmpegPath,log,onStage,id:randomUUID(),pending:new Map(),seq:0,version:0});
    this.dir=path.join(tempRoot,`mastering-${this.id}`);
  }
  /** vocalPath: this song's separated vocal, for de-essing (none: the window has no de-essing). */
  async open(audioPath,vocalPath){
    await mkdir(this.dir,{recursive:true});
    this.decoding=new AbortController();
    this.onStage({stage:'음원을 읽고 있습니다',progress:0.05});
    await decodeForClean(this.ffmpegPath,audioPath,this.dir,'source.wav',this.decoding.signal);
    if(vocalPath)await decodeForClean(this.ffmpegPath,vocalPath,this.dir,'vocal.wav',this.decoding.signal);
    this.child=spawn(this.settings.stemPython,[cleanScript(this.engineDirectory),'serve'],{cwd:this.dir,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'}});
    let tail='';this.child.stderr.on('data',d=>{tail=(tail+d).slice(-3000);});
    createInterface({input:this.child.stdout}).on('line',line=>{let m;try{m=JSON.parse(line);}catch{return;}if(m.stage&&m.id===undefined){this.onStage({stage:String(m.stage),progress:Number(m.progress)||0});return;}const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);m.ok?p.resolve(m.result):p.reject(new Error(m.error));});
    this.child.on('exit',()=>{for(const p of this.pending.values())p.reject(new Error(`정리 미리보기 엔진이 종료되었습니다. ${tail.trim().split(/\r?\n/).slice(-1)[0]||''}`.trim()));this.pending.clear();this.child=null;});
    this.child.on('error',error=>{this.log(`정리 미리보기 엔진 실행 실패: ${error.message}`);for(const p of this.pending.values())p.reject(new Error(`정리 미리보기 엔진을 실행하지 못했습니다. ${error.message}`));this.pending.clear();this.child=null;});
    // A worker that has just ended closes its input: the exit handler reports it.
    this.child.stdin.on('error',()=>{});
    const meta=await this.request({cmd:'open',path:'source.wav',vocal:vocalPath?'vocal.wav':null});
    this.meta=meta;return meta;
  }
  request(body){
    if(!this.child)return Promise.reject(new Error('정리 미리보기 엔진이 실행 중이 아닙니다.'));
    const id=++this.seq;
    return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.child.stdin.write(JSON.stringify({id,...body})+'\n');});
  }
  // Maps and preview chunks are numbered and kept apart: the window fetches the files right after each answer, so
  // only the oldest beyond a few of each kind are removed (the folder goes with the window).
  async keepNewest(list,name,files,keep){list.push(name);while(list.length>keep){const old=list.shift();for(const file of files(old))await rm(path.join(this.dir,file),{force:true});}}
  async analyze(params){
    const name=`m${++this.version}`,result=await this.request({cmd:'analyze',name,params});
    await this.keepNewest(this.maps||=[],name,old=>['art','ess','bands','need'].map(kind=>`${old}-${kind}.u8`),3);
    return {...result,name};
  }
  async preview(params,start,length=20){
    const name=`p${++this.version}`;const result=await this.request({cmd:'preview',name,params,start,length});
    await this.keepNewest(this.chunks||=[],name,old=>['a','b'].map(kind=>`${old}-${kind}.wav`),6);
    return {...result,name};
  }
  file(name){if(!/^[a-z0-9-]+\.(u8|wav)$/i.test(name))return null;return path.join(this.dir,name);}
  async close(){
    this.decoding?.abort();
    if(this.child){try{this.child.stdin.write(JSON.stringify({id:0,cmd:'quit'})+'\n');}catch{}const child=this.child;await new Promise(resolve=>{const t=setTimeout(()=>{try{child.kill();}catch{}resolve();},3000);child.once('exit',()=>{clearTimeout(t);resolve();});});}
    await rm(this.dir,{recursive:true,force:true}).catch(()=>{});
  }
}
