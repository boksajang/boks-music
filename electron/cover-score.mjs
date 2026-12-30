// The score of a Cover's source song for ACE Music: SheetSage2 (the same GGUF YuE2 covers use) run by yue-server.
// yue-server asks for a YuE2 model at start but only reads its tokenizer to transcribe, so a PC without YuE2 gets a
// 5 MB stand-in (YuE2-tokenizer.gguf: the pinned model's own header without its weights) instead of the 3.8 GB model.
import {spawn} from 'node:child_process';import {createHash} from 'node:crypto';import {readFile,writeFile,mkdir,stat,rename} from 'node:fs/promises';import {statSync} from 'node:fs';import path from 'node:path';
import {nativeCatalog,modelChoices} from './model-catalog.mjs';
import {serverPath,unusedPort,killNative} from './native-engine.mjs';
import {activeNative,nativeLayout} from './native-runtime.mjs';
import {verifyFile,verifiedModelsFile} from './verified-files.mjs';

const TOKENIZER_SOURCE='YuE2-3B-Q8_0.gguf';
export const coverTokenizer=Object.freeze({filename:'YuE2-tokenizer.gguf',headerBytes:5319205,headerSha256:'034e92531353ce504b76cd5c0a725cb8ce143c4d32a7d520591177556e755c23',bytes:5319232});
const sizeOf=file=>stat(file).then(info=>info.isFile()?info.size:-1,()=>-1);
export function coverPaths(modelPath){
  const native=activeNative(modelPath);return {...native,tokenizer:path.join(native.gguf,coverTokenizer.filename)};
}
// The file whose tokenizer the server reads: the stand-in, or an installed YuE2 model.
async function tokenizerModel(paths){
  if(await sizeOf(paths.tokenizer)===coverTokenizer.bytes)return paths.tokenizer;
  for(const choice of modelChoices){const file=path.join(paths.gguf,choice.backbone);if(await sizeOf(file)===nativeCatalog.models.find(model=>model.filename===choice.backbone)?.bytes)return file;}
  return '';
}
/** Whether ACE Music can make covers here: the server, SheetSage2 and a tokenizer are on disk. */
export async function inspectCoverParts(modelPath){
  const paths=coverPaths(modelPath);
  return await sizeOf(paths.executable)>0&&(await Promise.all(paths.transcriberFiles.map(async({asset,file})=>await sizeOf(file)===asset.bytes))).every(Boolean)&&!!await tokenizerModel(paths);
}
/** Brings the stand-in when no YuE2 model is installed: the first 5 MB of the pinned model, checked, tensors set to none. */
export async function ensureCoverTokenizer(modelPath,{signal,onProgress=()=>{},fetchImpl=fetch}={}){
  const paths=coverPaths(modelPath);if(await tokenizerModel(paths))return;
  const asset=nativeCatalog.models.find(model=>model.filename===TOKENIZER_SOURCE);let failure;
  for(let attempt=0;attempt<3;attempt++){
    if(signal?.aborted)throw new Error('설치가 취소되었습니다.');
    onProgress({stage:'Cover 분석 구성 받는 중'});
    try{
      const limit=AbortSignal.timeout(120000),response=await fetchImpl(asset.url,{redirect:'follow',headers:{Range:`bytes=0-${coverTokenizer.headerBytes-1}`},signal:signal?AbortSignal.any([signal,limit]):limit});
      // Without a range answer the whole 3.8 GB model would come.
      if(response.status!==206){await response.body?.cancel().catch(()=>{});throw new Error(`HTTP ${response.status}`);}
      const header=Buffer.from(await response.arrayBuffer());
      if(header.length!==coverTokenizer.headerBytes||createHash('sha256').update(header).digest('hex')!==coverTokenizer.headerSha256)throw new Error('받은 파일이 올바르지 않습니다');
      header.fill(0,8,16); // GGUF header: the number of tensors
      await mkdir(paths.gguf,{recursive:true});const part=paths.tokenizer+'.partial';
      await writeFile(part,Buffer.concat([header],coverTokenizer.bytes));await rename(part,paths.tokenizer);return;
    }catch(error){if(signal?.aborted)throw new Error('설치가 취소되었습니다.');failure=error;await new Promise(resolve=>setTimeout(resolve,1500));}
  }
  throw new Error(`Cover 분석 구성을 받지 못했습니다 (${failure.message}). 인터넷 연결을 확인하고 다시 시도하세요.`);
}
// The same source is asked for again by every further cover of it (생성 개수): its score is kept while the app runs.
const scores=new Map(),keyOf=(file,info)=>[path.resolve(file),info.size,info.mtimeMs].join('|');
export function coverScoreKnown({audioPath}){try{return scores.has(keyOf(audioPath,statSync(audioPath)));}catch{return false;}}
/**
 * Melody and chords of a recording as ABC (ACE Music follows a score with chords). On the GPU about 7 s and 2 GB for a
 * 4.5 minute song; a PC whose driver cannot run it falls back to the CPU (about a minute).
 */
export async function transcribeCover({modelPath,audioPath},{signal,onProgress=()=>{},log=()=>{}}={}){
  const info=await stat(audioPath),key=keyOf(audioPath,info);
  if(scores.has(key))return scores.get(key);
  const paths=coverPaths(modelPath),model=await inspectCoverParts(modelPath)&&await tokenizerModel(paths);
  if(!model)throw new Error('ACE Music의 Cover 구성이 없습니다. 환경설정의 음악 엔진 설치에서 ACE Music의 나머지 구성을 설치하세요.');
  onProgress({stage:'원곡 멜로디 분석 준비 중'});
  for(const {asset,file} of paths.transcriberFiles)if(!await verifyFile(file,asset,{cacheFile:verifiedModelsFile(modelPath),signal}))throw new Error('모델 크기 또는 SHA-256이 일치하지 않습니다: '+asset.filename);
  let failure;
  for(const device of await sizeOf(paths.cuda)>0?['cuda','cpu']:['cpu'])try{
    const abc=await runTranscriber({paths,model,modelPath,audioPath,device},{signal,onProgress,log});
    scores.delete(key);scores.set(key,abc);if(scores.size>8)scores.delete(scores.keys().next().value);return abc;
  }catch(error){if(signal?.aborted)throw new Error('작업이 취소되었습니다.');failure=error;log(`원곡 분석 실패 (${device}): ${error.message}`);}
  throw failure;
}
// A few seconds of plain tones: enough for both transcriber models to load and run.
function checkTones(){
  const rate=24000,seconds=6,data=Buffer.alloc(44+rate*seconds*2),notes=[262,330,392,523,392,330];
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(rate,24);data.writeUInt32LE(rate*2,28);data.writeUInt16LE(2,32);data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(data.length-44,40);
  for(let i=0;i<rate*seconds;i++)data.writeInt16LE(Math.round(9000*Math.exp(-(i%rate)/rate)*Math.sin(2*Math.PI*notes[Math.floor(i/rate)]*i/rate)),44+i*2);
  return data;
}
/** Starts the current server version and runs its transcriber once, before an update puts it to use. */
export async function checkCoverServer(modelPath,{cpu=false,signal,log=()=>{}}={}){
  const native=nativeLayout(modelPath),paths={...native,tokenizer:path.join(native.gguf,coverTokenizer.filename)};
  await ensureCoverTokenizer(modelPath,{signal});const model=await tokenizerModel(paths);let failure;
  for(const device of cpu?['cuda','cpu']:['cuda'])try{await runTranscriber({paths,model,modelPath,audio:{data:checkTones(),name:'check.wav'},device},{signal,onProgress(){},log});return;}
  catch(error){if(signal?.aborted)throw new Error('업데이트가 취소되었습니다.');failure=error;log(`새 실행 엔진 확인 실패 (${device}): ${error.message}`);}
  throw new Error(`새 실행 엔진이 이 PC에서 정상 실행되지 않아 기존 버전을 그대로 사용합니다. ${failure.message}`);
}
async function runTranscriber({paths,model,modelPath,audioPath,audio,device},{signal,onProgress,log}){
  const port=await unusedPort(),origin=`http://127.0.0.1:${port}`,cache=path.join(modelPath,'cache','cuda');await mkdir(cache,{recursive:true});
  const env={...process.env,CUDA_CACHE_PATH:cache,PATH:paths.server+path.delimiter+process.env.PATH,GGML_BACKEND:device==='cuda'?'CUDA0':'CPU'};
  delete env.YUE_CUDA_BACKEND;if(device==='cuda')env.YUE_CUDA_BACKEND=serverPath(paths.server,paths.cuda);
  const at=file=>serverPath(paths.server,file);
  // The decoder is only opened to make music: SheetSage2 itself stands in for it.
  const child=spawn(paths.executable,['--model',at(model),'--vae',at(paths.transcriber),'--transcriber',at(paths.transcriber),'--host','127.0.0.1','--port',String(port),'--max-batch','1'],{cwd:paths.server,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let failed='';child.once('error',error=>{failed=error.message;});
  for(const stream of [child.stdout,child.stderr])stream.on('data',data=>log(String(data).trimEnd()));
  const stop=()=>void killNative(child);signal?.addEventListener('abort',stop,{once:true});
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),alive=()=>{if(signal?.aborted)throw new Error('작업이 취소되었습니다.');if(failed||child.exitCode!==null)throw new Error(`원곡 분석 프로그램이 종료되었습니다${failed?`: ${failed}`:''}. 상세 로그를 확인하세요.`);};
  const call=async(route,options={})=>{alive();const limit=AbortSignal.timeout(30000),response=await fetch(origin+route,{...options,signal:signal?AbortSignal.any([signal,limit]):limit});if(!response.ok)throw new Error(`원곡 분석 HTTP ${response.status}: ${(await response.text()).slice(0,300)}`);return response;};
  try{
    for(const deadline=Date.now()+60000;;await wait(300)){alive();if(await fetch(origin+'/health',{signal:AbortSignal.timeout(3000)}).then(response=>response.ok,()=>false))break;if(Date.now()>deadline)throw new Error('원곡 분석 프로그램이 시작되지 않았습니다.');}
    onProgress({stage:`원곡 멜로디 분석 중${device==='cpu'?' · CPU라 1분 이상 걸릴 수 있습니다':''}`});
    const form=new FormData();form.append('audio',new Blob([audio?.data||await readFile(audioPath)]),audio?.name||'source'+path.extname(audioPath));
    const {id}=await (await call('/transcribe',{method:'POST',body:form})).json();if(typeof id!=='string'||!id)throw new Error('원곡 분석 작업을 시작하지 못했습니다.');
    for(const deadline=Date.now()+15*60000;;await wait(400)){
      const {status,error:reason}=await (await call('/job?id='+encodeURIComponent(id))).json();if(status==='done')break;
      if(status!=='running')throw new Error(`원곡의 멜로디를 분석하지 못했습니다${reason?` (${String(reason).slice(0,200)})`:''}.`);if(Date.now()>deadline)throw new Error('원곡 분석이 너무 오래 걸려 중단했습니다.');
    }
    if(audio)return ''; // a check: tones need not become a score
    const {abc}=await (await call('/job?id='+encodeURIComponent(id)+'&result=1')).json();
    if(typeof abc!=='string'||!/^K:/m.test(abc))throw new Error('원곡 분석에서 악보를 얻지 못했습니다.');
    return abc.trim()+'\n';
  }finally{signal?.removeEventListener('abort',stop);await killNative(child);}
}
