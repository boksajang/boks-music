/**
 * Fonts shipped with the app for GPU canvas scenes (licence: fonts/OFL.txt). They are loaded from the app itself,
 * so the preview, the thumbnails and the renderer draw the same letters on every PC.
 */
const FILES={
 pen:{family:'Boks Pen',weight:'400',url:()=>new URL('./fonts/NanumDaHaeng.ttf',import.meta.url).href},
 serif:{family:'Boks Serif',weight:'700',url:()=>new URL('./fonts/NanumMyeongjoBold.ttf',import.meta.url).href},
};
const FALLBACK='"Malgun Gothic","Apple SD Gothic Neo",sans-serif';
export const PEN=`"${FILES.pen.family}",${FALLBACK}`;
export const SERIF=`"${FILES.serif.family}",${FALLBACK}`;
/** Fonts a scene needs before its first frame; other scenes use the system font. */
export const SCENE_FONTS=Object.freeze({rainhighway:['pen'],harvest:['serif']});
const loading=new Map();
/** Loads fonts once per window. Fails when a file cannot be read; the caller decides whether that matters. */
export function loadFonts(names=Object.keys(FILES)){
 return Promise.all(names.map(name=>{
  if(!loading.has(name)){const {family,weight,url}=FILES[name],face=new FontFace(family,`url("${url()}")`,{weight});
   loading.set(name,face.load().then(ready=>{document.fonts.add(ready);},error=>{loading.delete(name);throw Error(`영상 글꼴을 불러오지 못했습니다(${family}): ${error?.message||error}`);}));}
  return loading.get(name);
 }));
}
