// Disk space an engine install still needs on this PC: only the parts that are not there yet are counted, whichever
// engine was installed first (the Stem and lyric runtimes are shared by YuE2 and ACE Music).
import {stat,readdir} from 'node:fs/promises';import path from 'node:path';
import {nativeCatalog,modelChoices} from './model-catalog.mjs';
import {macosCatalog,macModelChoices} from './macos-model-catalog.mjs';
import {aceCatalog,aceRoots} from './ace-catalog.mjs';
import {readAceReceipt} from './ace-engine.mjs';
import {inspectCoverParts} from './cover-score.mjs';
import {activeNative,NATIVE_VERSION} from './native-runtime.mjs';

// GB while installing (measured sizes rounded up: Stem 18.6, lyric runtime 14.7 and models 5.5, yue2.cpp with its
// archives, SheetSage2 and MERT 3.2 (covers of both engines), VAE 0.5, ACE Music 5.9 plus its package downloads, and models 8.6).
export const PART_GB=Object.freeze({cover:4,vae:1,stems:19,lyricRuntime:15,lyricModels:6,aceRuntime:aceCatalog.requiredDiskGB-10,aceModels:10});
const size=async file=>{try{const info=await stat(file);return info.isFile()?info.size:0;}catch{return 0;}};
const every=async files=>(await Promise.all(files.map(size))).every(bytes=>bytes>0);

/** What is on disk under the engine folder. `lyric` is inspectLyricRuntime's result. */
export async function inspectInstalledParts(settings,{lyric,platform=process.platform,arch=process.arch}={}){
  const root=settings.modelPath,gguf=path.join(root,'gguf'),models=[];
  let cover=false,vae=false,native=false;
  if(platform==='win32'){
    const complete=async filename=>{const asset=nativeCatalog.models.find(model=>model.filename===filename);return !!asset&&await size(path.join(gguf,filename))===asset.bytes;};
    for(const choice of modelChoices)if(await complete(choice.backbone))models.push(choice.id);
    vae=await complete('YuE2-Vae-F32.gguf');cover=await inspectCoverParts(root);native=cover&&activeNative(root).version===NATIVE_VERSION;
  }else if(platform==='darwin'){
    // Each Mac configuration keeps its own copy of the VAE and the transcriber beside its model.
    for(const choice of macModelChoices){const asset=macosCatalog.models.find(model=>model.filename===choice.backbone);if(await size(path.join(gguf,'audio-cpp',choice.id,choice.backbone))===asset.bytes)models.push(choice.id);}
    cover=vae=(await readdir(path.join(root,'runtimes',`${platform}-${arch}`)).catch(()=>[])).includes('audio-cpp-'+macosCatalog.runtime.version)&&models.length>0;
  }
  const stems=!!settings.stemPython&&await every([settings.stemPython,...['model_bs_roformer_ep_317_sdr_12.9755.ckpt','BS-Rofo-SW-Fixed.ckpt','BS-Rofo-SW-Fixed.yaml'].map(name=>path.join(root,'stems',name))]);
  const ace=aceRoots(root),aceReady=(await readAceReceipt(root))?.status==='installed',folders=await readdir(ace.models).catch(()=>[]);
  return {models,cover,native,vae,stems,lyricRuntime:!!lyric?.runtimeReady,lyricModels:!!lyric?.models?.length&&lyric.models.every(model=>model.installed),
    aceRuntime:aceReady&&await size(ace.python)>0&&await size(ace.executable)>0,
    aceModels:aceReady&&aceCatalog.models.folders.every(name=>folders.includes(name))&&folders.some(name=>aceCatalog.models.languageModel.test(name))};
}
function total(rows,checked){
  const missing=rows.filter(row=>!row.present);
  // One line per name: the lyric runtime and its models are one thing to the user.
  const items=[];for(const {label,gb} of missing){const item=items.find(row=>row.label===label);if(item)item.gb+=gb;else items.push({label,gb});}
  return {checked,requiredGB:missing.reduce((sum,row)=>sum+row.gb,0),items,present:[...new Set(rows.map(row=>row.label))].filter(label=>!items.some(item=>item.label===label))};
}
const shared=parts=>[{label:'Stem',gb:PART_GB.stems,present:parts?.stems},{label:'가사 분석',gb:PART_GB.lyricRuntime,present:parts?.lyricRuntime},{label:'가사 분석',gb:PART_GB.lyricModels,present:parts?.lyricModels}];
// Installing another YuE2 model brings the current server; a model already installed keeps the version it has.
export const yue2Space=(model,parts)=>total([{label:'YuE2 모델',gb:model.modelGB,present:parts?.models.includes(model.id)},{label:'실행 엔진 · Cover',gb:PART_GB.cover,present:parts?.native||(parts?.cover&&parts.models.includes(model.id))},{label:'실행 엔진 · Cover',gb:PART_GB.vae,present:parts?.vae},...shared(parts)],!!parts);
export const aceSpace=parts=>total([{label:'ACE Music 모델',gb:PART_GB.aceModels,present:parts?.aceModels},{label:'실행 환경',gb:PART_GB.aceRuntime,present:parts?.aceRuntime},{label:'Cover 분석',gb:PART_GB.cover,present:parts?.cover},...shared(parts)],!!parts);
