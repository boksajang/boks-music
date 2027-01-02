// Saving songs and Stems outside the app as WAV, MP3 (320 kbps) or both. A file already in the asked format is copied as
// it is, never encoded again. An MP3 carries the title and the album art. Nothing unfinished keeps a song's name: a file
// is made under a temporary name in the chosen folder and renamed when it is complete.
import {copyFile,open,rename,rm,stat} from 'node:fs/promises';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {ensureSpace} from './store.mjs';import {runVideoProcess} from './video-process.mjs';

export const EXPORT_FORMATS=Object.freeze(['wav','mp3','both']);
export const exportFormat=value=>EXPORT_FORMATS.includes(value)?value:'wav';
const formatsOf=format=>exportFormat(format)==='both'?['wav','mp3']:[exportFormat(format)];
const MP3_BYTES_PER_SECOND=40000,COVER_BYTES=2*1024*1024;
export const exportName=value=>String(value||'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().slice(0,100).replace(/[. ]+$/,'')||'노래';

/** Reserves "name.ext", "name (1).ext", … in a folder, so two exports at once never write the same file. */
export async function reserve(directory,name,extension){
  for(let n=0;n<10000;n++){const file=path.join(directory,`${name}${n?` (${n})`:''}.${extension}`);try{await (await open(file,'wx')).close();return file;}catch(error){if(error.code!=='EEXIST')throw error;}}
  throw new Error('같은 이름의 파일이 너무 많습니다. 다른 폴더를 선택하세요.');
}
async function encode(row,format,output,{ffmpegPath,signal,log}){
  if(!ffmpegPath)throw new Error('형식을 바꾸는 데 필요한 FFmpeg가 없습니다. 환경설정에서 음악 엔진을 설치하세요.');
  const common=['-hide_banner','-nostdin','-v','error','-y','-i',row.audioPath];
  if(format==='wav')return runVideoProcess(ffmpegPath,[...common,'-map','0:a:0','-map_metadata','-1','-c:a','pcm_s16le','-f','wav',output],{signal,log});
  const tags=['-map_metadata','-1','-metadata',`title=${row.title}`,'-id3v2_version','3','-c:a','libmp3lame','-b:a','320k','-f','mp3',output];
  // No -frames:v here: it would end the music with the picture. 320 kbps exists up to 48 kHz stereo; FFmpeg picks the nearest rate MP3 has.
  if(row.artPath)try{return await runVideoProcess(ffmpegPath,[...common,'-i',row.artPath,'-map','0:a:0','-map','1:v:0','-ac','2','-c:v','mjpeg','-q:v','2','-vf','scale=1000:1000:force_original_aspect_ratio=decrease','-disposition:v:0','attached_pic','-metadata:s:v','title=Album cover','-metadata:s:v','comment=Cover (front)',...tags],{signal,log});}
  catch(error){if(signal?.aborted)throw error;log(`앨범아트를 넣지 못해 음악만 저장합니다: ${error.message}`);}
  return runVideoProcess(ffmpegPath,[...common,'-map','0:a:0','-ac','2',...tags],{signal,log});
}
/** One song in one format; `target` is the reserved or chosen file. */
async function save(row,format,target,options){
  const temporary=path.join(path.dirname(target),`.boks-${randomUUID()}.partial`);
  try{
    if(path.extname(row.audioPath).toLowerCase()==='.'+format)await copyFile(row.audioPath,temporary);else await encode(row,format,temporary,options).catch(error=>{if(!options.ffmpegPath||options.signal?.aborted)throw error;options.log(`${row.title}: ${error.message}`);throw new Error(`${format.toUpperCase()} 파일로 바꾸지 못했습니다. 원본 음원과 저장 공간을 확인하세요.`);});
    if(options.signal?.aborted)throw new Error('내보내기를 취소했습니다.');
    const bytes=(await stat(temporary)).size;
    // 320 kbps is a fixed rate, so a cut-off MP3 shows in its size.
    if(!bytes||format==='mp3'&&path.extname(row.audioPath).toLowerCase()!=='.mp3'&&row.duration>1&&bytes<row.duration*MP3_BYTES_PER_SECOND*.95)throw new Error('음원 파일을 끝까지 만들지 못했습니다.');
    await rename(temporary,target);
  }catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}
}
async function neededBytes(rows,format){
  let bytes=0;for(const row of rows){const size=(await stat(row.audioPath).catch(()=>null))?.size||0;for(const kind of formatsOf(format))bytes+=path.extname(row.audioPath).toLowerCase()==='.'+kind?size:kind==='mp3'?(row.duration||600)*MP3_BYTES_PER_SECOND+COVER_BYTES:(row.duration||600)*192000;}
  return Math.ceil(bytes);
}
/**
 * rows: {audioPath, title, name?, artPath?, duration?}. With `file` (one song, one format) exactly that file is written;
 * otherwise every song goes to `directory`, numbered when a name is taken. A song that fails does not stop the others.
 */
export async function exportSongs({rows,format,directory,file,ffmpegPath,signal,onProgress=()=>{},log=()=>{}}){
  const kinds=formatsOf(format),folder=file?path.dirname(file):directory,files=[],failed=[];
  await ensureSpace(folder,await neededBytes(rows,format));
  for(const [index,row] of rows.entries()){
    if(signal?.aborted)break;onProgress({done:index,total:rows.length,title:row.title});
    if(!(await stat(row.audioPath).catch(()=>null))?.isFile()){failed.push({title:row.title,format:'',reason:'음원 파일을 찾을 수 없습니다.'});continue;}
    for(const kind of kinds){
      let target='';
      try{target=file||await reserve(folder,exportName(row.name||row.title),kind);await save(row,kind,target,{ffmpegPath,signal,log});files.push(target);}
      catch(error){if(target&&!file)await rm(target,{force:true}).catch(()=>{});if(signal?.aborted)break;failed.push({title:row.title,format:kind,reason:error.code==='ENOSPC'?'저장 공간이 부족합니다.':['EPERM','EACCES','EBUSY'].includes(error.code)?'저장할 파일이 다른 프로그램에서 열려 있거나 폴더에 쓸 권한이 없습니다.':String(error.message).slice(0,300)});}
    }
  }
  onProgress({done:rows.length,total:rows.length});
  return {files,failed,cancelled:!!signal?.aborted};
}
