// The audio-separator version of the Stem runtime. New installs pin it in engines/setup-runtime.ps1 and
// engines/setup-macos.mjs (tests/stem-package.test.mjs keeps the three in step); an installed runtime with an
// older version is updated in place before its next Stem job. Its dependencies are unchanged since 0.47.0, so
// only the package itself is replaced (--no-deps keeps the pinned torch/CUDA build untouched).
import {spawn} from 'node:child_process';import {access,readdir,mkdir} from 'node:fs/promises';import path from 'node:path';
export const STEM_SEPARATOR_VERSION='0.49.1';
// <runtime root>/<profile venv>/(Scripts|bin)/python[.exe]
export const stemRuntimeRoot=stemPython=>path.dirname(path.dirname(path.dirname(stemPython)));
async function sitePackages(stemPython,platform){
  const venv=path.dirname(path.dirname(stemPython));
  if(platform==='win32')return [path.join(venv,'Lib','site-packages')];
  const lib=path.join(venv,'lib');return (await readdir(lib).catch(()=>[])).filter(name=>/^python3\.\d+$/.test(name)).map(name=>path.join(lib,name,'site-packages'));
}
export async function stemPackageCurrent(stemPython,{platform=process.platform,version=STEM_SEPARATOR_VERSION}={}){
  for(const folder of await sitePackages(stemPython,platform)){try{await access(path.join(folder,`audio_separator-${version}.dist-info`));return true;}catch{}}
  return false;
}
async function uvFor(stemPython,platform){
  const root=stemRuntimeRoot(stemPython);
  if(platform==='win32')return path.join(root,'uv.exe');
  // macOS: electron/macos-installer.mjs extracts uv into <runtime root>/uv-<version>/.
  for(const name of (await readdir(root).catch(()=>[])).filter(entry=>/^uv-/.test(entry)).sort().reverse()){
    for(const candidate of [path.join(root,name,'uv'),path.join(root,name,'uv-aarch64-apple-darwin','uv')]){try{await access(candidate);return candidate;}catch{}}
  }
  return '';
}
export function stemPackageInstallArgs(stemPython,stemDevice,version=STEM_SEPARATOR_VERSION){
  return ['pip','install','--python',stemPython,'--only-binary',':all:','--no-deps',`audio-separator[${stemDevice==='cuda'?'gpu':'cpu'}]==${version}`];
}
let pending=null;const attempted=new Set();
// Updates once per app run; a failure (offline, …) is logged and the installed version keeps working.
// A cancelled job stops waiting at once; uv finishes on its own so the package is never left half replaced.
export function ensureStemPackage(settings,{signal,...options}={}){
  const update=updateStemPackage(settings,options);if(!signal)return update;
  let abort;const stopped=new Promise(resolve=>{abort=()=>resolve(false);if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});});
  return Promise.race([update,stopped]).finally(()=>signal.removeEventListener('abort',abort));
}
function updateStemPackage(settings,{onProgress=()=>{},log=()=>{},platform=process.platform,run=runUv}={}){
  const python=settings?.stemPython;if(!python||attempted.has(python))return pending||Promise.resolve(false);
  return pending||=(async()=>{
    try{
      if(await stemPackageCurrent(python,{platform}))return false;
      attempted.add(python);
      const uv=await uvFor(python,platform);if(!uv){log('Stem 패키지 업데이트: 프로젝트 Python 설치 도구(uv)를 찾지 못해 기존 버전을 사용합니다.');return false;}
      await access(uv);
      onProgress({stage:`음원 분리 엔진 업데이트 중 (audio-separator ${STEM_SEPARATOR_VERSION})`});
      const root=stemRuntimeRoot(python),temp=path.join(root,'temp');await mkdir(temp,{recursive:true});
      await run(uv,stemPackageInstallArgs(python,settings.stemDevice),{UV_CACHE_DIR:path.join(root,'uv-cache'),UV_PYTHON_INSTALL_DIR:path.join(root,'python'),UV_NO_MODIFY_PATH:'1',UV_PYTHON_INSTALL_REGISTRY:'0',TEMP:temp,TMP:temp,TMPDIR:temp});
      if(!await stemPackageCurrent(python,{platform}))throw new Error('설치 후에도 새 버전을 찾지 못했습니다.');
      log(`Stem 패키지를 audio-separator ${STEM_SEPARATOR_VERSION}로 업데이트했습니다.`);return true;
    }catch(error){log(`Stem 패키지 업데이트 실패, 기존 버전을 계속 사용합니다: ${error.message}`);return false;}
    finally{pending=null;}
  })();
}
function runUv(uv,args,env){
  return new Promise((resolve,reject)=>{
    const child=spawn(uv,args,{windowsHide:true,shell:false,env:{...process.env,...env},stdio:['ignore','pipe','pipe']});let tail='';
    const keep=data=>{tail=(tail+data).slice(-1500);};child.stdout.on('data',keep);child.stderr.on('data',keep);
    const timer=setTimeout(()=>child.kill(),300000);
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{clearTimeout(timer);code?reject(new Error(tail.trim().split(/\r?\n/).slice(-3).join(' ')||`uv 종료 코드 ${code}`)):resolve();});
  });
}
