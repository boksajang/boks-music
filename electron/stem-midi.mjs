// MIDI files of separated stems. engines/stem_midi.py writes the notes of each track once (stem-notes-<track>.json beside
// the stem, tied to its audio file); saving builds a standard MIDI file from them, one track per stem.
import {readFile,rename,rm,stat,writeFile} from 'node:fs/promises';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {stemLabel} from './stem-label.mjs';import {exportName,reserve} from './track-export.mjs';

const VERSION=1,MODEL_FOLDER=['models','stem-midi'];
// engines/stem_midi.py downloads and checks these (tests/stem-midi.test.mjs keeps the two in step).
export const MIDI_MODELS=Object.freeze([{file:'dettato-2.0.1-py3-none-any.whl',bytes:71547},{file:'dettato/model.safetensors',bytes:61227952},{file:'dettato-evidence/model.safetensors',bytes:19731388},{file:'dettato-drums/model.safetensors',bytes:20195244}]);
/** Bytes the next conversion has to download. */
export async function missingMidiBytes(modelPath){let missing=0;for(const {file,bytes} of MIDI_MODELS)if((await stat(path.join(modelPath,...MODEL_FOLDER,file)).catch(()=>null))?.size!==bytes)missing+=bytes;return missing;}
// What a player should sound like (General MIDI, 0-based) and the track's name in a DAW.
const SOUND={Vocal:53,'Lead Vocal':53,'Backing Vocal':52,Bass:33,Guitar:24,Keys:0,Piano:0,Strings:48,Brass:61,Woodwind:73,Synth:81,Instrumental:0,Other:0};
const DRUMS=new Set(['Drum','Percussion']);
export const midiKind=value=>value==='midi'||value==='midi-one';
const notesPath=audioPath=>path.join(path.dirname(audioPath),`${path.basename(audioPath,path.extname(audioPath))}.notes.json`);
const stampOf=async audioPath=>{const info=await stat(audioPath);return `${info.size}:${Math.round(info.mtimeMs)}`;};
const validNotes=notes=>Array.isArray(notes)&&notes.every(note=>Array.isArray(note)&&note.length===4&&note.every(Number.isFinite)&&note[0]>=0&&note[1]>note[0]&&note[2]>=0&&note[2]<=127);

/** The saved notes of a stem, or null when they were not written yet or the audio changed. */
export async function savedNotes(audioPath){
  try{const data=JSON.parse(await readFile(notesPath(audioPath),'utf8'));return data.version===VERSION&&data.stamp===await stampOf(audioPath)&&validNotes(data.notes)?data.notes:null;}catch{return null;}
}
export async function saveNotes(audioPath,notes){
  if(!validNotes(notes))throw new Error('미디 변환 결과가 올바르지 않습니다.');
  const file=notesPath(audioPath),temporary=`${file}.${randomUUID()}.tmp`;
  await writeFile(temporary,JSON.stringify({version:VERSION,stamp:await stampOf(audioPath),notes}));
  try{await rename(temporary,file);}catch(error){await rm(temporary,{force:true});throw error;}
}

const varLen=n=>{const bytes=[n&127];while((n>>=7))bytes.unshift((n&127)|128);return bytes;};
const text=(type,value)=>{const data=[...Buffer.from(String(value),'utf8')];return [0xff,type,...varLen(data.length),...data];};
function chunk(events){
  events.sort((a,b)=>a.t-b.t||a.order-b.order);const out=[];let last=0;
  for(const event of events){for(const byte of varLen(event.t-last))out.push(byte);for(const byte of event.bytes)out.push(byte);last=event.t;}
  out.push(0,0xff,0x2f,0);const head=Buffer.alloc(8);head.write('MTrk');head.writeUInt32BE(out.length,4);return Buffer.concat([head,Buffer.from(out)]);
}
/**
 * tracks: [{name, notes: [[start s, end s, pitch, velocity], …]}]. The notes keep the time of the recording: 120 BPM,
 * 480 ticks a beat, so one second is 960 ticks. Drums are on channel 10.
 */
export function stemMidi({title,tracks}){
  const tick=seconds=>Math.round(seconds*960);let channel=0;
  const chunks=[chunk([{t:0,order:0,bytes:text(3,title||'Boks Music')},{t:0,order:1,bytes:[0xff,0x51,3,0x07,0xa1,0x20]},{t:0,order:1,bytes:[0xff,0x58,4,4,2,24,8]}])];
  for(const {name,notes} of tracks){
    const drum=DRUMS.has(name);let use=9;if(!drum){use=channel;channel=(channel+1)%15;if(channel===9)channel=10;}
    const events=[{t:0,order:0,bytes:text(3,name)}];if(!drum)events.push({t:0,order:1,bytes:[0xc0|use,SOUND[name]??0]});
    // The same key sounding twice would be cut by the first note's end: a note ends where the next one on its key begins.
    const keys=new Map();for(const note of [...notes].sort((a,b)=>a[0]-b[0])){const row={on:tick(note[0]),off:Math.max(tick(note[0])+1,tick(note[1])),pitch:note[2],velocity:Math.min(127,Math.max(1,Math.round(note[3])))},previous=keys.get(row.pitch);if(previous&&previous.off>row.on){if(previous.on===row.on)continue;previous.off=row.on;}keys.set(row.pitch,row);
      events.push({t:row.on,order:3,bytes:[0x90|use,row.pitch,row.velocity]},{get t(){return row.off;},order:2,bytes:[0x80|use,row.pitch,0]});}
    chunks.push(chunk(events));
  }
  const head=Buffer.alloc(14);head.write('MThd');head.writeUInt32BE(6,4);head.writeUInt16BE(1,8);head.writeUInt16BE(chunks.length,10);head.writeUInt16BE(480,12);
  return Buffer.concat([head,...chunks]);
}
async function writeMidi(target,data){
  const temporary=path.join(path.dirname(target),`.boks-${randomUUID()}.partial`);
  try{await writeFile(temporary,data);await rename(temporary,target);}catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}
}
/**
 * Writes the MIDI files of stems whose notes are saved: every stem into `file` (one file with a track each), or one file
 * per stem into `directory`. A stem without a single note is reported, never written as an empty file.
 */
export async function exportStemMidi({title,stems,file,directory}){
  const files=[],failed=[],ready=[];
  for(const stem of stems){
    const name=stemLabel(stem.audioPath),notes=await savedNotes(stem.audioPath);
    if(!notes)failed.push({title:name,format:'midi',reason:'음표로 옮기지 못했습니다.'});else if(!notes.length)failed.push({title:name,format:'midi',reason:'음표로 옮길 만한 소리를 찾지 못했습니다.'});else ready.push({name,notes});
  }
  if(file){if(ready.length){await writeMidi(file,stemMidi({title,tracks:ready}));files.push(file);}}
  else for(const row of ready){
    let target='';
    try{target=await reserve(directory,exportName(`${title} - ${row.name}`),'mid');await writeMidi(target,stemMidi({title:`${title} - ${row.name}`,tracks:[row]}));files.push(target);}
    catch(error){if(target)await rm(target,{force:true}).catch(()=>{});failed.push({title:row.name,format:'midi',reason:error.code==='ENOSPC'?'저장 공간이 부족합니다.':['EPERM','EACCES','EBUSY'].includes(error.code)?'선택한 폴더에 저장할 수 없습니다.':error.message});}
  }
  return {files,failed};
}
