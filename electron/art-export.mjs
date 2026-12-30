import path from 'node:path';
import {constants} from 'node:fs';import {copyFile,open,writeFile} from 'node:fs/promises';
import {validatePng} from './codex.mjs';
import {ensureSpace} from './store.mjs';
import {stat} from 'node:fs/promises';

const isPng=async file=>{const handle=await open(file,'r');try{const head=Buffer.alloc(8);await handle.read(head,0,8,0);return head.equals(Buffer.from([137,80,78,71,13,10,26,10]));}finally{await handle.close();}};
/** Saves the art as PNG. Uploaded JPG and WEBP art is converted by `toPng` (file → PNG bytes); a PNG is copied as it is. */
export async function exportAlbumArt(source,title,directory,{toPng}={}) {
  if(!source)throw new Error('다운로드할 앨범아트가 없습니다.');
  const converted=await isPng(source)||!toPng?null:await toPng(source);
  if(converted&&!converted.length)throw new Error('앨범아트 이미지를 읽을 수 없습니다. 다른 이미지를 업로드하세요.');
  if(!converted)await validatePng(source);
  await ensureSpace(directory,converted?.length??(await stat(source)).size);
  let name=Array.from(String(title||'노래').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim()).slice(0,100).join('').replace(/[. ]+$/,'')||'노래';
  while(Buffer.byteLength(name,'utf8')>220)name=Array.from(name).slice(0,-1).join('');
  for(let index=0;index<10000;index++){
    const destination=path.join(directory,`${name}_album_art${index?` (${index})`:''}.png`);
    try{if(converted)await writeFile(destination,converted,{flag:'wx'});else await copyFile(source,destination,constants.COPYFILE_EXCL);return destination;}
    catch(error){if(error.code!=='EEXIST')throw error;}
  }
  throw new Error('동일한 이름의 파일이 너무 많습니다. 다른 폴더를 선택하세요.');
}
