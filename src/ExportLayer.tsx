import {useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
export type ExportFormat='wav'|'mp3'|'both';
export const exportFormats:{id:ExportFormat;label:string;detail:string}[]=[
 {id:'wav',label:'WAV',detail:'음질 손실이 없습니다. 편집하거나 보관할 때 좋습니다.'},
 {id:'mp3',label:'MP3 320 kbps',detail:'파일이 작습니다. 곡 제목과 앨범아트도 함께 넣습니다.'},
 {id:'both',label:'WAV + MP3',detail:'곡마다 두 파일을 한 폴더에 저장합니다.'}
];
const topDialog=(element:HTMLElement|null)=>{const dialogs=document.querySelectorAll('[role="dialog"]');return dialogs.item(dialogs.length-1)===element;};
/** Saves the chosen songs as WAV, MP3 or both. Songs that could not be saved stay listed with their reason. */
export function ExportLayer({tracks,format:initial,save,cancel,done,close}:{tracks:Row[];format:ExportFormat;save:(format:ExportFormat)=>Promise<Row>;cancel:()=>void;done:(result:Row)=>void;close:()=>void}){
 const surface=useRef<HTMLElement>(null);
 const [format,setFormat]=useState<ExportFormat>(initial),[saving,setSaving]=useState(false),[stopping,setStopping]=useState(false),[progress,setProgress]=useState<Row|null>(null),[error,setError]=useState(''),[result,setResult]=useState<Row|null>(null);
 useEffect(()=>window.boks?.onProgress?.(value=>{const v=value as Row;if(v.kind==='export')setProgress(v);}),[]);
 useEffect(()=>{surface.current?.focus();},[]);
 useEffect(()=>{const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!saving&&topDialog(surface.current))close();};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);});
 const start=async()=>{setError('');setProgress(null);setStopping(false);setSaving(true);try{const saved=await save(format);if(saved.failed?.length)setResult(saved);else if(!saved.dismissed)done(saved);}catch(failure){setError(failure instanceof Error?failure.message:String(failure));}finally{setSaving(false);setProgress(null);}};
 const compressed=tracks.filter(track=>/\.mp3$/i.test(String(track.audioPath||''))).length,one=tracks.length===1;
 return <div className="modal-backdrop"><section ref={surface} tabIndex={-1} className="modal export-layer" role="dialog" aria-modal="true" aria-labelledby="export-heading" onClick={event=>event.stopPropagation()}>
  <div className="modal-title"><div><span className="eyebrow">EXPORT</span><h2 id="export-heading">음악 내보내기</h2></div><button title="닫기" aria-label="음악 내보내기 닫기" disabled={saving} onClick={close}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
  {result?<><p className="export-summary">파일 {result.files.length}개를 저장했고, {result.failed.length}개는 저장하지 못했습니다.</p>
   <ul className="export-failed">{result.failed.map((item:Row,index:number)=><li key={index}><strong>{item.title}{item.format?` · ${String(item.format).toUpperCase()}`:''}</strong><span>{item.reason}</span></li>)}</ul>
   <div className="modal-buttons"><button className="primary" onClick={close}>확인</button></div></>
  :<><p className="export-summary">{one?`「${tracks[0].title}」`:`선택한 ${tracks.length}곡`}을 저장할 형식을 선택하세요.</p>
   <div className="modal-choices" role="radiogroup" aria-label="저장 형식">{exportFormats.map(item=><label key={item.id} className={format===item.id?'selected':''}><input type="radio" name="export-format" value={item.id} checked={format===item.id} disabled={saving} onChange={()=>setFormat(item.id)}/><span><strong>{item.label}</strong><small>{item.detail}</small></span></label>)}</div>
   {compressed>0&&format!=='mp3'&&<p className="export-note">{one?'이 곡은':`${compressed}곡은`} 원본이 MP3입니다. WAV로 저장해도 음질은 좋아지지 않습니다.</p>}
   {saving&&<div className="export-progress" role="status"><span>{progress?progress.title?`${progress.done+1} / ${progress.total} · ${progress.title}`:'마무리하고 있습니다':'저장할 위치를 선택하세요'}</span><i><b style={{width:`${progress?Math.round(progress.done/Math.max(1,progress.total)*100):0}%`}}/></i></div>}
   {error&&<p className="job-error">{error}</p>}
   <div className="modal-buttons"><button className="secondary" disabled={stopping||(saving&&!progress)} onClick={()=>{if(saving){setStopping(true);cancel();}else close();}}>{saving?stopping?'취소하는 중':'내보내기 취소':'취소'}</button><button className="primary" disabled={saving} onClick={()=>void start()}>{saving?'내보내는 중':one&&format!=='both'?'저장 위치 선택':'폴더 선택'}</button></div></>}
 </section></div>;
}
