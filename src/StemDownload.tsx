import {useEffect,useRef} from 'react';
import {exportFormats,type ExportFormat} from './ExportLayer';
export type StemFormat=ExportFormat|'midi'|'midi-one';
// One track makes one MIDI file, so a single MIDI entry is enough here.
const choices:{id:StemFormat;label:string}[]=[...exportFormats.map(({id,label})=>({id,label})),{id:'midi',label:'MIDI'}];
/** The download icon of one track: pressing it lists the formats, choosing one asks where to save. */
export function StemDownload({label,disabled,save}:{label:string;disabled:boolean;save:(format:StemFormat)=>void}){
 const button=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const trigger=button.current,list=menu.current;if(!trigger||!list)return;
  // A popover sits above the dialog and is never clipped by its scrolling; the browser closes it on Escape or a press elsewhere.
  list.setAttribute('popover','auto');trigger.popoverTargetElement=list;
  let opened=NaN;const close=()=>{if(list.matches(':popover-open'))list.hidePopover();};
  // The last scroll event of a movement can arrive after the press: only a button that really moved closes its menu.
  const scrolled=()=>{if(Math.abs(trigger.getBoundingClientRect().top-opened)>4)close();};
  const toggled=(event:Event)=>{
   const open=(event as ToggleEvent).newState==='open';if(open)opened=trigger.getBoundingClientRect().top;trigger.setAttribute('aria-expanded',String(open));if(!open){opened=NaN;list.style.visibility='';return;}
   const at=trigger.getBoundingClientRect(),box=list.getBoundingClientRect(),below=at.bottom+6;
   list.style.left=`${Math.max(8,Math.min(innerWidth-box.width-8,at.right-box.width))}px`;list.style.top=`${below+box.height>innerHeight-8?Math.max(8,at.top-box.height-6):below}px`;
   list.style.visibility='visible';list.querySelector('button')?.focus();
  };
  const scroller=trigger.closest('dialog');list.addEventListener('toggle',toggled);scroller?.addEventListener('scroll',scrolled);addEventListener('resize',close);
  return()=>{list.removeEventListener('toggle',toggled);scroller?.removeEventListener('scroll',scrolled);removeEventListener('resize',close);};
 },[]);
 const move=(step:number)=>{const rows=[...menu.current!.querySelectorAll('button')],index=rows.indexOf(document.activeElement as HTMLButtonElement);rows[(index+step+rows.length)%rows.length].focus();};
 return <><button ref={button} type="button" className="stem-download" aria-haspopup="menu" aria-expanded="false" aria-label={`${label} 다운로드`} title="다운로드" disabled={disabled}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/></svg></button>
  <div ref={menu} className="stem-download-menu" role="menu" aria-label={`${label} 저장 형식`} onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();move(event.key==='ArrowDown'?1:-1);}}}>{choices.map(item=><button key={item.id} type="button" role="menuitem" onClick={()=>{menu.current?.hidePopover();save(item.id);}}>{item.label}</button>)}</div></>;
}
