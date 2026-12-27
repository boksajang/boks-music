// ACE Music V1 Flash: the app starts the ACE service (acemusic serve) on a free loopback port when a song
// needs it, keeps it while songs follow one another, and shuts it down before other GPU work, after 5 idle
// minutes and when the app quits. Songs are taken from the service as WAV. ACE's generation record (its session
// folder: music tokens, score and decoder state) stays in the app's data folder for 구간 다시 만들기 (Retake) — its raw
// PCM (audio.f32, 38 MB per 100 s) only while the service runs; later it is rebuilt from the song's WAV. A record
// that no song refers to any more is removed (startup, permanent deletion).
import {spawn} from 'node:child_process';import {readFileSync} from 'node:fs';import {access,readFile,writeFile,mkdir,rm} from 'node:fs/promises';import net from 'node:net';import http from 'node:http';import path from 'node:path';
import {aceCatalog,aceRoots,aceEnvironment,acePathProblem} from './ace-catalog.mjs';
import {readdir,stat,rename} from 'node:fs/promises';
import {inspectCoverParts,transcribeCover,coverScoreKnown} from './cover-score.mjs';
import {instrumentalScore} from './instrumental-score.mjs';
import {parseScore} from './score.mjs';
const exists=async file=>{try{await access(file);return true;}catch{return false;}};
export async function readAceReceipt(modelPath){try{return JSON.parse(await readFile(aceRoots(modelPath).receipt,'utf8'));}catch{return null;}}
export async function inspectAce(settings,{platform=process.platform}={}){
  if(platform!=='win32')return {available:false,message:'ACE Music은 현재 Windows NVIDIA GPU에서 사용할 수 있습니다.'};
  const roots=aceRoots(settings.modelPath),receipt=await readAceReceipt(settings.modelPath);
  if(receipt?.status!=='installed')return {available:false,installed:false,message:'ACE Music이 설치되어 있지 않습니다.'};
  const missing=[];
  if(!await exists(roots.executable))missing.push('실행 파일');
  if(!await exists(roots.python))missing.push('Python 환경');
  for(const folder of aceCatalog.models.folders)if(!await exists(path.join(roots.models,folder)))missing.push(`모델(${folder})`);
  if(!(await readdir(roots.models).catch(()=>[])).some(name=>aceCatalog.models.languageModel.test(name)))missing.push('모델(언어 모델)');
  if(missing.length)return {available:false,installed:true,status:'repair-needed',message:`ACE Music 구성 파일이 없습니다: ${missing.join(', ')}. ACE Music을 다시 설치하세요.`};
  // A folder moved to a longer path after the install: ACE cannot run there (Windows MAX_PATH).
  const tooLong=acePathProblem(settings.modelPath);if(tooLong)return {available:false,installed:true,status:'path-too-long',message:tooLong};
  return {available:true,installed:true,version:receipt.version,message:`ACE Music ${receipt.version} · ${receipt.plan||'NVIDIA GPU'} · 청취 검증 별도`};
}
/** Covers by ACE Music: the engine itself plus the parts that write the source's score. */
export async function inspectAceCover(settings,ace){
  if(!ace.available)return {available:false,installed:ace.installed,...(ace.status?{status:ace.status}:{}),message:ace.message};
  const ready=await inspectCoverParts(settings.modelPath);
  return {available:ready,installed:true,message:ready?'원곡의 악보를 분석해 ACE Music이 새 스타일로 부릅니다. · 청취 검증 별도':'ACE Music의 Cover 구성이 없습니다. 환경설정의 음악 엔진 설치에서 ACE Music의 나머지 구성을 설치하세요.'};
}
const freePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.unref();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});});
let service=null,idleTimer=null;
const IDLE_MS=5*60*1000;
// Requests to the local service go over plain HTTP with a new connection each time (no pooled keep-alive socket, no
// global fetch): inside the Electron main process a pooled request to the service could wait forever for its answer.
function call(base,route,{method='GET',body,signal,raw=false,timeout=30000}={}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('작업이 취소되었습니다.'));return;}
    const payload=body!==undefined?Buffer.from(JSON.stringify(body)):null;
    const request=http.request(base+route,{method,agent:false,headers:{Connection:'close',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},response=>{
      const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('error',fail);
      response.on('end',()=>{
        finish();const data=Buffer.concat(chunks);
        if(response.statusCode<200||response.statusCode>=300){reject(Object.assign(new Error(`ACE Music 요청 실패 (${response.statusCode}) ${data.toString('utf8').slice(0,300)}`.trim()),{status:response.statusCode}));return;}
        if(raw){resolve(data);return;}
        try{resolve(JSON.parse(data.toString('utf8')));}catch(error){reject(new Error(`ACE Music 응답을 읽지 못했습니다: ${error.message}`));}
      });
    });
    const timer=setTimeout(()=>request.destroy(Object.assign(new Error(`ACE Music 서비스가 ${Math.round(timeout/1000)}초 안에 응답하지 않았습니다.`),{name:'TimeoutError'})),timeout);
    const abort=()=>request.destroy(new Error('작업이 취소되었습니다.'));
    function finish(){clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    function fail(error){finish();reject(error);}
    signal?.addEventListener('abort',abort,{once:true});request.on('error',fail);
    request.end(payload||undefined);
  });
}
const wait=(ms,signal)=>new Promise((resolve,reject)=>{const timer=setTimeout(resolve,ms);signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('작업이 취소되었습니다.'));},{once:true});});
// The engine folder under a Korean (non-ASCII) name: two native libraries read a path wrongly there and the language
// model never loads. Python imports this module at start in every ACE process and corrects the path they are given; the
// installed packages stay as they are, and nothing changes under an ASCII path.
// - tvm_ffi widens a DLL's UTF-8 path byte by byte (xgrammar): the DLL is loaded from its real path first, tvm_ffi then
//   finds it by its plain name.
// - torch's FileStore opens its file through the system code page: the path is given relative to the working folder.
const PATH_FIX=`import sys
if sys.platform == 'win32':
    import importlib.abc, importlib.util, os

    def _plain(path):
        text = os.fspath(path)
        return not isinstance(text, str) or text.isascii()

    def _tvm(module):
        original = module.load_module
        def load_module(path, *args, **kwargs):
            if not _plain(path) and os.path.isfile(path):
                import ctypes
                ctypes.WinDLL(os.fspath(path))
                path = os.path.basename(path)
            return original(path, *args, **kwargs)
        module.load_module = load_module

    def _torch(module):
        original = getattr(module, 'FileStore', None)
        if original is None:
            return
        class FileStore(original):
            def __init__(self, path, *args, **kwargs):
                if not _plain(path):
                    try:
                        path = os.path.relpath(path)
                    except ValueError:
                        pass
                super().__init__(path, *args, **kwargs)
        module.FileStore = FileStore

    _FIXES = {'tvm_ffi.module': _tvm, 'torch.distributed': _torch}

    class _Finder(importlib.abc.MetaPathFinder):
        def find_spec(self, name, path=None, target=None):
            fix = _FIXES.pop(name, None)
            if fix is None:
                return None
            spec = importlib.util.find_spec(name)
            if spec is None or spec.loader is None:
                return spec
            run = spec.loader.exec_module
            def exec_module(module):
                run(module)
                fix(module)
            spec.loader.exec_module = exec_module
            return spec

    sys.meta_path.insert(0, _Finder())
`;
export async function acePythonPath(modelPath){
  const folder=path.join(aceRoots(modelPath).config,'site');await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,'sitecustomize.py'),PATH_FIX);return folder;
}
// The engine's own reason for a failed start (its last error line), for the message.
const failureOf=tail=>{const rows=tail.split(/\r?\n/).map(line=>/\|\s*(?:ERROR|CRITICAL)\s*\|[^|]*\|\s*(.+)/.exec(line)?.[1]).filter(Boolean);return (rows.find(row=>/failed to load/i.test(row))||rows.at(-1)||'').slice(0,300);};
async function startService(settings,{signal,onProgress,log}){
  const roots=aceRoots(settings.modelPath),receipt=await readAceReceipt(settings.modelPath);
  // Only a service whose model is loaded is used again; one left half-loaded is replaced.
  if(service?.ready&&service.modelPath===settings.modelPath&&service.child.exitCode===null)return service;
  await releaseAce({force:!service?.ready});
  const tooLong=acePathProblem(settings.modelPath);if(tooLong)throw new Error(tooLong);
  // Leftovers of an earlier run go first: temporary files and generation records no song refers to.
  await rm(roots.temp,{recursive:true,force:true}).catch(()=>{});await pruneSessions(settings.modelPath);
  // Songs of earlier versions went to the engine folder and were removed after every song: nothing there is kept.
  if(sessionRoot&&path.resolve(sessionRoot)!==path.resolve(roots.songs))await rm(roots.songs,{recursive:true,force:true}).catch(()=>{});
  await Promise.all([songsRoot(settings.modelPath),roots.temp].map(folder=>mkdir(folder,{recursive:true})));
  const port=await freePort(),base=`http://127.0.0.1:${port}`;
  const args=['serve','--models',roots.models,'--out',songsRoot(settings.modelPath),'--port',String(port),...(receipt?.serviceArgs||[])];
  const env={...aceEnvironment(settings.modelPath),ACEMUSIC_PYTHON:roots.python,PYTHONPATH:await acePythonPath(settings.modelPath),...(receipt?.serviceEnv||{}),ACEMUSIC_HOST:base};
  log?.(`ACE Music 서비스 시작: ${args.join(' ')}`);
  const child=spawn(roots.executable,args,{cwd:roots.root,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
  let tail='';const keep=data=>{tail=(tail+data).slice(-4000);};child.stdout.on('data',keep);child.stderr.on('data',keep);
  const exited=new Promise(resolve=>child.once('exit',code=>resolve(code)));child.once('error',error=>keep(String(error.message)));
  service={child,port,base,modelPath:settings.modelPath,exited,busy:false,tail:()=>tail};
  // Loading takes minutes (vLLM warm-up); the queue already shows the elapsed time.
  onProgress?.({stage:'ACE Music 모델 로드 및 음악 생성 중'});
  const started=Date.now(),mine=service;
  // Cancelled or failed while loading: the service goes at once, it would keep the GPU memory otherwise.
  try{for(;;){
    if(signal?.aborted){await releaseAce();throw new Error('작업이 취소되었습니다.');}
    if(child.exitCode!==null){const output=tail.trim().split(/\r?\n/).slice(-3).join(' ');service=null;throw new Error(`ACE Music 서비스가 시작되지 못했습니다.${output?' '+output:''}`);}
    try{
      const identity=await call(base,'/api/identity',{timeout:3000});
      if(identity?.service!=='acemusic')throw new Error('다른 프로그램이 포트를 사용 중입니다.');
      const info=await call(base,'/api/info',{timeout:5000});
      if(info.readiness==='ready')break;
      if(info.readiness==='failed'){log?.(`ACE Music 서비스 기록\n${tail}`);const reason=failureOf(tail);throw new Error(`ACE Music 모델을 불러오지 못했습니다.${reason?' '+reason:''}`);}
      if(info.readiness==='cold')await call(base,'/api/model/wake',{method:'POST',body:{}}).catch(()=>{});
    }catch(error){if(/불러오지 못했|다른 프로그램/.test(error.message)){await releaseAce();throw error;}}
    if(Date.now()-started>15*60*1000){await releaseAce();throw new Error('ACE Music 모델을 15분 안에 불러오지 못했습니다.');}
    await wait(1000,signal);
  }}catch(error){if(service===mine)await releaseAce({force:true});throw error;}
  mine.ready=true;
  log?.(`ACE Music 준비 완료 (${Math.round((Date.now()-started)/1000)}초)`);
  return service;
}
// Frees the GPU: called before other GPU work, on idle and when the app quits. A running song is never cut.
// A release already under way (the idle timer's) is waited for: its GPU memory is free only when it ends.
let releasing=null;
export async function releaseAce({force=false}={}){
  clearTimeout(idleTimer);idleTimer=null;
  await releasing;
  const current=service;if(!current||(current.busy&&!force))return;
  service=null;
  const work=releasing=endService(current).finally(()=>{if(releasing===work)releasing=null;});
  await work;
}
async function endService(current){
  try{await call(current.base,'/api/shutdown',{method:'POST',body:{},timeout:5000});}catch{}
  const ended=await Promise.race([current.exited.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),current.ready?20000:4000))]);
  if(!ended&&current.child.pid)await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(current.child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});killer.on('close',resolve);killer.on('error',resolve);});
  await stripPcm(current.modelPath);
}
export const aceRunning=()=>!!service;
const STAGES={plan:'곡 구성을 계획하는 중',abc:'멜로디 악보를 쓰는 중',music:'음악을 만드는 중'};
export async function runAce(request,{signal,onProgress=()=>{},log=()=>{}}){
  if(!['generate','cover'].includes(request.operation))throw new Error('ACE Music이 지원하지 않는 작업입니다.');
  const settings=request.settings;clearTimeout(idleTimer);
  const source=request.operation==='cover'?await coverSource(request,{signal,onProgress,log}):null;
  const current=await startService(settings,{signal,onProgress,log});current.busy=true;
  // The chosen length is a reference, never a fixed cut: a given `duration` makes ACE stop decoding exactly there
  // (the song ends mid-phrase at 2:59 / 4:59). Without it ACE plans the length from the lyrics and ends the song
  // itself; max_duration only bounds a runaway plan. An instrumental has no lyrics to size it: the chosen length is
  // its ceiling (user decision) and the caption asks the plan to stay within it.
  const duration=Math.max(10,Math.min(600,Number(request.targetDuration||request.instrumentalDuration)||180));
  const minutes=Math.round(duration/30)/2,reference=`Up to ${minutes} minute${minutes===1?'':'s'} long.`;
  const caption=source?(request.instrumental?`Instrumental, ${String(request.style||'').trim()}, no vocals, no singing, no choir, no spoken words`:request.style):request.instrumental?`${String(request.style||'').trim().replace(/[.\s]*$/,'.')} ${reference}`:request.style;
  // A cover is as long as its score; a little room lets it end by itself, and fitCover ends one that plays on.
  const length=source?source.duration:duration;
  const body={caption,lyrics:request.instrumental?'':request.lyrics||'',...(source?{score:source.abc}:{}),max_duration:source?Math.min(600,Math.ceil(length)+COVER_ROOM):request.instrumental?duration:Math.min(600,duration+120),seed:request.seed,batch:1};
  let id='';
  try{
    const created=await call(current.base,'/api/sessions',{method:'POST',body});id=created.id;await stopIfCancelled(current,id,signal);
    await writeFile(path.join(request.outputDir,'ace-request.json'),JSON.stringify({request:body,options:created.options},null,2));
    log(`ACE Music ${source?'Cover':'곡'} 시작 ${id} · seed ${created.options?.seed}`);
    if(source&&!created.options?.score)throw new Error('ACE Music이 악보를 받지 않았습니다. ACE Music을 다시 설치해 보세요.');
    const {status,plan,lastError,score:written}=await follow(current,id,{signal,onProgress,log,duration:length}),score=source&&!/^K:/m.test(written)?source.abc:written;
    if(signal?.aborted)throw new Error('작업이 취소되었습니다.');
    if(status!=='complete')throw new Error(lastError?`ACE Music 생성 실패: ${lastError}`:'ACE Music이 곡을 끝까지 만들지 못했습니다.');
    onProgress({stage:'완성된 곡을 저장하는 중',progress:100});
    let audio=await call(current.base,`/api/sessions/${id}/wav`,{raw:true,timeout:120000});
    // The WAV is the raw PCM times one gain (ACE fits each song's peak): a retake reuses this song's gain so the
    // kept and the new parts stay at one level, and rebuilds the raw PCM from the WAV.
    const gain=wavGain(path.join(sessionDir(settings.modelPath,id),'audio.f32'),audio);
    if(audio.length<1000||audio.toString('ascii',0,4)!=='RIFF')throw new Error('ACE Music이 올바른 WAV 파일을 돌려주지 않았습니다.');
    // Its record stays as long as ACE made it (a retake checks that): the full sample count is kept beside it.
    let full=0;
    if(source){const fitted=fitCover(audio,length);if(fitted!==audio)full=wavSamples(audio).samples.length;if(full)log(`ACE Music Cover가 악보 끝(${length.toFixed(1)}초) 뒤에도 이어져 끝을 맞췄습니다.`);audio=fitted;}
    const audioPath=path.join(request.outputDir,'audio.wav');await writeFile(audioPath,audio,{flag:'wx'});
    // The score ACE wrote before the music (its abc stage): the song's 악보 보기 reads it.
    if(/^K:/m.test(score))await writeFile(path.join(request.outputDir,'score.abc'),score.replace(/<\/abc>\s*$/,'').trim()+'\n','utf8');
    const kept=keepSession(gain);if(!kept)log('ACE Music 생성 기록의 음량 배율을 재지 못해 기록을 보관하지 않습니다.');
    const metadata={engine:'ace-music',version:aceCatalog.version,modelRevision:aceCatalog.models.revision,seed:request.seed,...(source?{cover:true,sourceDuration:length}:{targetDuration:duration}),plan,instrumental:!!request.instrumental,listeningValidated:false,...(kept?{ace:{session:id,gain,...(full?{samples:full}:{})}}:{})};
    await writeFile(path.join(request.outputDir,'ace-result.json'),JSON.stringify(metadata,null,2));
    if(kept)id='';
    return {audioPath,metadata};
  }finally{
    // A song that did not finish (or whose record could not be kept) leaves nothing in ACE's folders.
    if(id)await dropSession(current,id,log);
    current.busy=false;
    if(service===current){clearTimeout(idleTimer);idleTimer=setTimeout(()=>void releaseAce(),IDLE_MS);idleTimer.unref?.();}
  }
}
// The score ACE follows for a cover: the source's melody and chords; an instrumental cover gives the sung melody to the
// instrument, as YuE2 covers do. The GPU is free for the analysis: a resident service goes first unless this source's
// score is already known.
async function coverSource(request,{signal,onProgress,log}){
  const input={modelPath:request.settings.modelPath,audioPath:request.audioPath};
  if(!coverScoreKnown(input))await releaseAce();
  let abc=await transcribeCover(input,{signal,onProgress,log});
  await writeFile(path.join(request.outputDir,'source-score.abc'),abc,'utf8');
  if(request.instrumental)abc=instrumentalScore(abc).abc;
  const duration=Math.max(parseScore(abc).duration||0,Number(request.sourceDuration)||0);
  if(duration>590)throw new Error('ACE Music Cover는 10분보다 짧은 곡만 만들 수 있습니다.');
  return {abc,duration};
}
// The request that starts a song is always read to its answer: cancelled in between, the song's id would be lost and
// ACE would go on making it.
async function stopIfCancelled(current,id,signal){
  if(!signal?.aborted)return;
  await call(current.base,`/api/sessions/${id}/stop`,{method:'POST',body:{},timeout:5000}).catch(()=>{});
  throw new Error('작업이 취소되었습니다.');
}
// Follows a song (or a retake) on the service until it ends: real progress from the music tokens (25 per second of
// music) and the rendered audio against the planned length.
async function follow(current,id,{signal,onProgress,log,duration}){
  let since=0,status='',plan=null,lastError='',done=0,shown=-1,score='';
  const abort=()=>{if(id)void call(current.base,`/api/sessions/${id}/stop`,{method:'POST',body:{},timeout:5000}).catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    while(!['complete','failed','stopped'].includes(status)){
      if(signal?.aborted)throw new Error('작업이 취소되었습니다.');
      if(current.child.exitCode!==null)throw new Error('ACE Music 서비스가 작업 중에 종료되었습니다.');
      const page=await call(current.base,`/api/sessions/${id}/events?since=${since}`,{signal});
      const events=page.events||[];let stage='';
      // The score stage sends one event per token (each with the whole score): pages of 256 follow at once.
      for(const event of events){
        since=Math.max(since,event.seq||0);
        const total=Number(plan?.duration)||duration;
        if(event.event==='metadata')plan=event.metadata;
        else if(event.event==='abc'&&typeof event.text==='string')score=event.text;
        else if(event.event==='lm_progress'&&STAGES[event.stage]){stage=STAGES[event.stage];if(event.stage==='music'&&Number.isFinite(event.tokens))done=Math.max(done,event.tokens/(total*25));}
        else if(event.event==='audio'&&Number.isFinite(event.end)){stage='음악을 만드는 중';done=Math.max(done,event.end/48000/total);}
        else if(event.event==='error'||event.event==='warning'){if(event.event==='error')lastError=event.message||lastError;log(`ACE Music ${event.event}: ${event.message||''}`);}
      }
      // Real progress: music tokens (25 per second of music) and rendered audio against the planned length.
      const percent=Math.min(99,Math.round(done*100));
      if(stage&&percent!==shown){shown=percent;onProgress({stage,...(done>0?{progress:percent}:{})});}
      status=page.status||status;
      if(!['complete','failed','stopped'].includes(status)&&events.length<256)await wait(700,signal);
    }
  }finally{signal?.removeEventListener('abort',abort);}
  return {status,plan,lastError,score};
}
async function dropSession(current,id,log){
  // A stopped song becomes deletable a moment later (ACE answers 'Wait until the song has finished').
  for(let attempt=0;;attempt++){
    try{await call(current.base,'/api/library',{method:'POST',body:{action:'delete_song',id},timeout:15000});return;}
    catch(error){if(attempt<40&&error.status===400&&/wait until/i.test(error.message)){await new Promise(resolve=>setTimeout(resolve,500));continue;}log(`ACE Music 임시 곡 정리 실패: ${error.message}`);return;}
  }
}
// ---- Generation records (구간 다시 만들기) ---------------------------------------------------------------------------
// Records are song data: they live in the app data folder (moved, copied and deleted with the library), not in the
// engine folder. Without main (install scripts, tests) they stay in ACE's own song folder.
let sessionRoot='';
export function setAceSessionRoot(dir){sessionRoot=dir;}
const songsRoot=modelPath=>sessionRoot||aceRoots(modelPath).songs;
const sessionDir=(modelPath,id)=>path.join(songsRoot(modelPath),'versions',id);
const SESSION_ID=/^[a-f\d]{32}$/;
// The app tells which records its songs still use (set by main; an install or a test without it keeps none).
let keeper=()=>new Set();
export function setAceSessionKeeper(fn){keeper=fn;}
/** Least-squares gain of the WAV against the raw PCM (the WAV is the PCM times one gain, limited at its peaks). */
export function fitGain(f32,wav){
  let fw=0,ff=0;const n=Math.min(f32.length,wav.length);
  for(let i=0;i<n;i+=7){const a=f32[i],b=wav[i];if(Math.abs(b)>0.8)continue;fw+=a*b;ff+=a*a;}
  return ff>0?fw/ff:0;
}
/** Interleaved float samples of a PCM WAV (16/24/32-bit integer or 32-bit float). */
// A cover whose score is played out may improvise on until it is cut off mid-phrase: past the score's end (4 s of
// ringing or a late ending are left alone) it fades out over the next 3 seconds.
const COVER_ROOM=15,COVER_TAIL=4,COVER_FADE=3;
export function fitSamples(samples,seconds,rate=48000,channels=2){
  const from=Math.round(seconds*rate),fade=COVER_FADE*rate;
  if(samples.length/channels<=from+COVER_TAIL*rate)return samples;
  const out=samples.slice(0,(from+fade)*channels);
  for(let i=from*channels;i<out.length;i++)out[i]*=Math.cos((Math.floor(i/channels)-from)/fade*Math.PI/2);
  return out;
}
export function fitCover(wav,seconds){
  const {rate,channels,bits,format,samples}=wavSamples(wav),fitted=fitSamples(samples,seconds,rate,channels);
  if(fitted===samples)return wav;
  const float=format===3,bytes=bits/8,end=fitted.length/channels,out=Buffer.alloc(44+end*channels*bytes);
  out.write('RIFF',0);out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);out.writeUInt16LE(float?3:1,20);out.writeUInt16LE(channels,22);out.writeUInt32LE(rate,24);out.writeUInt32LE(rate*channels*bytes,28);out.writeUInt16LE(channels*bytes,32);out.writeUInt16LE(bits,34);out.write('data',36);out.writeUInt32LE(end*channels*bytes,40);
  for(let i=0;i<end*channels;i++){
    const value=fitted[i],o=44+i*bytes;
    if(float)out.writeFloatLE(value,o);else if(bytes===3)out.writeIntLE(Math.round(value*8388608),o,3);else if(bytes===2)out.writeInt16LE(Math.round(value*32768),o);else out.writeInt32LE(Math.round(value*2147483647),o);
  }
  return out;
}
export function wavSamples(buf){
  let o=12,fmt=null;
  while(o+8<=buf.length){
    const tag=buf.toString('ascii',o,o+4),n=buf.readUInt32LE(o+4);
    if(tag==='fmt ')fmt={format:buf.readUInt16LE(o+8),channels:buf.readUInt16LE(o+10),rate:buf.readUInt32LE(o+12),bits:buf.readUInt16LE(o+22)};
    if(tag==='data'&&fmt){
      const data=buf.subarray(o+8,o+8+Math.min(n,buf.length-o-8)),bytes=fmt.bits/8,count=Math.floor(data.length/bytes),out=new Float32Array(count);
      const float=fmt.format===3;
      for(let i=0;i<count;i++)out[i]=float?data.readFloatLE(i*4):bytes===3?data.readIntLE(i*3,3)/8388608:bytes===2?data.readInt16LE(i*2)/32768:data.readInt32LE(i*4)/2147483648;
      return {...fmt,samples:out};
    }
    o+=8+n+(n&1);
  }
  throw new Error('WAV 파일을 읽지 못했습니다.');
}
function wavGain(f32Path,wav){
  try{const raw=readFileSync(f32Path),f32=new Float32Array(raw.buffer,raw.byteOffset,raw.length>>2);return Number(fitGain(f32,wavSamples(wav).samples).toFixed(6));}catch{return 0;}
}
// A song whose gain could not be measured cannot be retaken (record dropped). The record keeps its raw PCM only while
// the service runs: the service still writes and flushes it after a song ends (and opens it for a retake), so the PCM
// files are removed once the service has exited (stripPcm) and before it starts again.
const keepSession=gain=>gain>0.05&&gain<20;
async function stripPcm(modelPath){
  const root=path.join(songsRoot(modelPath),'versions');
  for(const name of await readdir(root).catch(()=>[]))if(SESSION_ID.test(name))for(const file of ['audio.f32','audio.f32.part'])await rm(path.join(root,name,file),{force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
async function pruneSessions(modelPath){
  const keep=keeper(),root=path.join(songsRoot(modelPath),'versions');
  for(const name of await readdir(root).catch(()=>[]))if(SESSION_ID.test(name)&&!keep.has(name))await rm(path.join(root,name),{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
  await stripPcm(modelPath);
}
// Removes the records no song refers to (startup and after an install); a running service is left alone.
export async function sweepAceSongs(modelPath){if(service)return;await pruneSessions(modelPath);}
/** Whether a song's generation record can still be retaken. */
export async function aceSessionReady(modelPath,id){return !!id&&SESSION_ID.test(id)&&await stat(path.join(sessionDir(modelPath,id),'session.json')).then(info=>info.isFile(),()=>false);}
/** Removes records of songs deleted for good (the service drops them from its library when it runs). */
export async function removeAceSessions(modelPath,ids){
  for(const id of ids.filter(x=>SESSION_ID.test(String(x)))){
    if(service&&service.modelPath===modelPath&&!service.busy)await dropSession(service,id,()=>{});
    await rm(sessionDir(modelPath,id),{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
  }
}
/**
 * 구간 다시 만들기: a new take of a kept song — from a point (`seconds`: the audio before it is kept, the rest is
 * written again) or from a bar of the score (`abcPrefix`: the score up to that bar is kept, the rest of the score and
 * all the audio are written again). The raw PCM is rebuilt from the song's WAV and gain first. Returns the new record
 * (kept like a song) and its raw PCM path; the caller builds the final audio at the song's gain.
 */
export async function retakeAce(request,{signal,onProgress=()=>{},log=()=>{}}){
  const settings=request.settings,dir=sessionDir(settings.modelPath,request.sessionId);
  if(!await aceSessionReady(settings.modelPath,request.sessionId))throw new Error('이 곡의 ACE Music 생성 기록이 없어 구간을 다시 만들 수 없습니다.');
  clearTimeout(idleTimer);
  const current=await startService(settings,{signal,onProgress,log});current.busy=true;
  let id='';
  try{
    // The raw PCM: still there while the service that made the song runs, otherwise rebuilt from the WAV (the service
    // creates an empty file when it lists a record, so the size decides). Written aside and renamed into place.
    const pcm=path.join(dir,'audio.f32'),{samples}=wavSamples(await readFile(request.audioPath)),size=await stat(pcm).then(info=>info.size,()=>-1),count=Math.max(samples.length,Number(request.samples)||0);
    // A cover fitted to its score is shorter than its record: the rest, never heard, is silence.
    if(size!==count*4){
      onProgress({stage:'원곡 오디오를 준비하는 중'});
      const raw=new Float32Array(count);for(let i=0;i<samples.length;i++)raw[i]=samples[i]/request.gain;
      const part=pcm+'.part';await writeFile(part,Buffer.from(raw.buffer,raw.byteOffset,raw.byteLength));
      await rm(pcm,{force:true,maxRetries:5,retryDelay:200});await rename(part,pcm);
      log(`ACE Music 원곡 오디오 복원 ${(samples.length/96000).toFixed(2)}초 (이전 ${size<0?'없음':size+' bytes'})`);
    }
    const body={seed:request.seed,...(request.abcPrefix?{abc_prefix:request.abcPrefix}:{seconds:request.seconds})};
    const created=await call(current.base,`/api/sessions/${request.sessionId}/retake`,{method:'POST',body});id=created.id;await stopIfCancelled(current,id,signal);
    log(`ACE Music 구간 다시 만들기 ${request.sessionId} → ${id} · ${request.abcPrefix?'악보 앞부분 유지':`${Number(request.seconds).toFixed(2)}초까지 유지`} · seed ${request.seed}`);
    onProgress({stage:request.abcPrefix?'멜로디 악보를 다시 쓰는 중':'음악을 다시 만드는 중'});
    const {status,plan,lastError,score}=await follow(current,id,{signal,onProgress,log,duration:request.duration});
    if(signal?.aborted)throw new Error('작업이 취소되었습니다.');
    if(status!=='complete')throw new Error(lastError?`ACE Music 생성 실패: ${lastError}`:'ACE Music이 곡을 끝까지 만들지 못했습니다.');
    // The new take's raw PCM is read once (the caller copies what it needs); PCM files go when the service exits.
    const raw=await readFile(path.join(sessionDir(settings.modelPath,id),'audio.f32'));
    const result={sessionId:id,raw:new Float32Array(raw.buffer,raw.byteOffset,raw.length>>2),plan,score:score.replace(/<\/abc>\s*$/,'').trim()};
    id='';return result;
  }finally{
    if(id)await dropSession(current,id,log);
    current.busy=false;
    if(service===current){clearTimeout(idleTimer);idleTimer=setTimeout(()=>void releaseAce(),IDLE_MS);idleTimer.unref?.();}
  }
}
/**
 * 같은 이름 구간 함께 바꾸기: the whole song sung again from a given score (ACE's own path for an edited score: the
 * model plans from the caption and lyrics, then takes this score in place of writing one). Nothing is kept: the raw
 * audio is read and the record removed. The raw PCM comes from the record when the service has written all of it,
 * otherwise from its WAV divided by that WAV's own gain.
 */
export async function renderAceScore(request,{signal,onProgress=()=>{},log=()=>{}}){
  const settings=request.settings;clearTimeout(idleTimer);
  const current=await startService(settings,{signal,onProgress,log});current.busy=true;
  let id='';
  try{
    const body={caption:request.caption,lyrics:request.lyrics||'',score:request.score,max_duration:Math.min(600,Math.ceil(Number(request.duration)||180)+60),seed:request.seed,batch:1};
    const created=await call(current.base,'/api/sessions',{method:'POST',body});id=created.id;await stopIfCancelled(current,id,signal);
    log(`ACE Music 악보로 노래 만들기 ${id} · seed ${created.options?.seed} · 악보 ${created.options?.score?'받음':'없음'}`);
    if(!created.options?.score)throw new Error('ACE Music이 악보를 받지 않았습니다. ACE Music을 다시 설치해 보세요.');
    const stage=request.stage||'새 멜로디로 노래하는 중';onProgress({stage});
    const {status,lastError}=await follow(current,id,{signal,onProgress:p=>onProgress(p.stage==='음악을 만드는 중'?{...p,stage}:p),log,duration:request.duration});
    if(signal?.aborted)throw new Error('작업이 취소되었습니다.');
    if(status!=='complete')throw new Error(lastError?`ACE Music 생성 실패: ${lastError}`:'ACE Music이 곡을 끝까지 만들지 못했습니다.');
    const wav=wavSamples(await call(current.base,`/api/sessions/${id}/wav`,{raw:true,timeout:120000}));
    const file=await readFile(path.join(sessionDir(settings.modelPath,id),'audio.f32')).catch(()=>Buffer.alloc(0));
    let raw=new Float32Array(file.buffer,file.byteOffset,file.length>>2);
    if(raw.length<wav.samples.length){
      const gain=fitGain(raw,wav.samples);if(!(gain>0.05&&gain<20))throw new Error('ACE Music이 만든 노래의 음량을 재지 못했습니다.');
      raw=wav.samples.map(v=>v/gain);log(`ACE Music 악보 노래: 원시 오디오가 덜 써져 WAV에서 복원 (배율 ${gain.toFixed(4)})`);
    }else raw=raw.slice(0,wav.samples.length);
    const sessionId=request.keep?id:'';if(request.keep)id='';
    return {raw,sessionId};
  }finally{
    if(id)await dropSession(current,id,log);
    current.busy=false;
    if(service===current){clearTimeout(idleTimer);idleTimer=setTimeout(()=>void releaseAce(),IDLE_MS);idleTimer.unref?.();}
  }
}
