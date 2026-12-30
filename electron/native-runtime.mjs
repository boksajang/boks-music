// The yue2.cpp server on disk and the score transcriber that belongs to it. Each server version has its own folder, so
// a new one is prepared beside the version in use; a PC that has not updated keeps working with the older one.
// Since version 6 the transcriber is two files (SheetSage2 and the MERT encoder), kept in a folder of their own because
// SheetSage2 keeps the file name of the single file version 3.4.0 reads.
import {statSync} from 'node:fs';import {readFile,rm} from 'node:fs/promises';import path from 'node:path';
import {nativeCatalog} from './model-catalog.mjs';

export const NATIVE_VERSION=nativeCatalog.runtime.version,LEGACY_VERSIONS=Object.freeze(['3.4.0']);
const LEGACY_ARCHIVES=['runtime-3aa7859346605a63.zip'];
const LEGACY_TRANSCRIBER='SheetSage2-Q8_0.gguf';
const folderOf=version=>'yue2-cpp-'+version;
/** Where one version keeps its files, installed or not. `transcriberFiles` are the catalog rows of its transcriber. */
export function nativeLayout(modelPath,version=NATIVE_VERSION){
  const server=path.join(modelPath,'runtimes',folderOf(version)),gguf=path.join(modelPath,'gguf'),legacy=version!==NATIVE_VERSION;
  const files=legacy?[nativeCatalog.models.find(model=>model.filename===LEGACY_TRANSCRIBER)]:nativeCatalog.transcriber.files;
  const folder=legacy?gguf:path.join(gguf,nativeCatalog.transcriber.folder);
  return {version,server,gguf,executable:path.join(server,nativeCatalog.runtime.executable),cuda:path.join(server,nativeCatalog.cuda.backendSubdir,'ggml-cuda.dll'),
    transcriber:path.join(folder,files[0].filename),transcriberFiles:files.map(asset=>({asset,file:path.join(folder,asset.filename)}))};
}
const sizeOf=file=>{try{return statSync(file).size;}catch{return -1;}};
const usable=layout=>sizeOf(layout.executable)>0&&layout.transcriberFiles.every(({asset,file})=>sizeOf(file)===asset.bytes);
/** The version score transcription uses: the current one once it is complete, an older complete one until then. */
export function activeNative(modelPath){
  const current=nativeLayout(modelPath);if(usable(current))return current;
  return LEGACY_VERSIONS.map(version=>nativeLayout(modelPath,version)).find(usable)||current;
}
/** The transcriber files that go with a transcriberPath from the settings: the MERT encoder beside SheetSage2, or none. */
export function transcriberFiles(transcriberPath){
  const folder=path.dirname(transcriberPath||'');
  if(path.basename(folder)===nativeCatalog.transcriber.folder)return nativeCatalog.transcriber.files.map(asset=>({asset,file:path.join(folder,asset.filename)}));
  const asset=nativeCatalog.models.find(model=>model.filename===path.basename(transcriberPath||''));return asset?[{asset,file:transcriberPath}]:[];
}
/**
 * After an update: the older server, its single file transcriber and its archive (about 2 GB) go. Nothing is removed while
 * the current version is incomplete or `settings` still name an older file. Music models are never touched.
 */
export async function removeOlderNative(settings){
  const {modelPath}=settings;if(activeNative(modelPath).version!==NATIVE_VERSION)return [];
  const inUse=file=>[settings.nativeExecutable,settings.transcriberPath].some(used=>used&&path.resolve(used)===path.resolve(file)),failures=[];
  const remove=async(target,options)=>{try{await rm(target,{force:true,maxRetries:5,retryDelay:500,...options});}catch(error){failures.push(`${target}: ${error.message}`);}};
  for(const layout of LEGACY_VERSIONS.map(version=>nativeLayout(modelPath,version))){
    if(inUse(layout.executable)||inUse(layout.transcriber))continue;
    await remove(layout.server,{recursive:true});await remove(layout.transcriber);
  }
  for(const name of LEGACY_ARCHIVES)await remove(path.join(modelPath,'downloads',name));
  return failures;
}
/** The source commit of the server that made a song (each version ships its own runtime.json). */
export async function nativeCommit(executable){
  try{return JSON.parse(await readFile(path.join(path.dirname(executable),'runtime.json'),'utf8')).commit||'';}catch{return '';}
}
/** What 업데이트 offers: null when nothing older is in use. `downloadMB` counts only what is not here yet. */
export function nativeUpdate(settings,platform=process.platform){
  const {modelPath}=settings;if(platform!=='win32'||!modelPath)return null;
  // YuE2 names its server in the settings; ACE Music covers find theirs on disk.
  const chosen=LEGACY_VERSIONS.map(version=>nativeLayout(modelPath,version)).find(layout=>settings.nativeExecutable&&path.resolve(settings.nativeExecutable)===path.resolve(layout.executable)&&sizeOf(layout.executable)>0);
  const active=chosen||activeNative(modelPath);if(active.version===NATIVE_VERSION)return null;
  const downloads=path.join(modelPath,'downloads'),next=nativeLayout(modelPath),here=(asset,file)=>sizeOf(file)===asset.bytes;
  const rows=[...[['runtime',nativeCatalog.runtime],['cuda',nativeCatalog.cuda]].map(([kind,asset])=>[asset,path.join(downloads,`${kind}-${asset.sha256.slice(0,16)}.zip`)]),...next.transcriberFiles.map(({asset,file})=>[asset,file])];
  const bytes=rows.reduce((sum,[asset,file])=>sum+(here(asset,file)?0:asset.bytes),0);
  return {from:active.version,to:NATIVE_VERSION,downloadMB:Math.ceil(bytes/2**20),requiredGB:Math.ceil(bytes/2**30+1.2)};
}
