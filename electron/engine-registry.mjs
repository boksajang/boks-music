// Register an adapter once here; the renderer discovers its selection without paths.
export const engineRegistry = Object.freeze([
  {id:'yue2-cpp',role:'music',name:'YuE2 / yue2.cpp',adapter:'native',platforms:['win32']},
  {id:'yue2-cpp-transcriber',role:'cover',name:'YuE2 (SheetSage2 / yue2.cpp)',adapter:'native',platforms:['win32']},
  {id:'audio-cpp-yue2',role:'music',name:'YuE2 / audio.cpp Metal',adapter:'audio-cpp',platforms:['darwin']},
  {id:'audio-cpp-sheetsage2',role:'cover',name:'SheetSage2 / audio.cpp Metal',adapter:'audio-cpp',platforms:['darwin']},
  // An optional second music engine, installed on its own (electron/ace-installer.mjs); never the default.
  {id:'ace-music',role:'music',name:'ACE Music V1 Flash',adapter:'ace',platforms:['win32'],optional:true},
  // Covers by ACE Music: SheetSage2 writes the source's score, ACE sings it (electron/cover-score.mjs).
  {id:'ace-cover',role:'cover',name:'ACE Music V1 Flash (SheetSage2)',adapter:'ace',platforms:['win32'],optional:true},
  {id:'bs-roformer',role:'stems',name:'BS-RoFormer',adapter:'python'}
]);
export const enginesForPlatform=(platform=process.platform)=>engineRegistry.filter(e=>!e.platforms||e.platforms.includes(platform));
// The first required engine of each role (optional engines are chosen by the user).
export const defaultEngineSelection=Object.fromEntries(enginesForPlatform().filter(e=>!e.optional).reverse().map(e=>[e.role,e.id]));
export const selectedEngineId=(settings,role)=>settings?.engineSelection?.[role]||defaultEngineSelection[role];
export function selectedEngine(settings,operation){
  const role=operation==='generate'?'music':operation;
  const id=selectedEngineId(settings,role);
  const entry=enginesForPlatform().find(e=>e.role===role&&e.id===id);
  if(!entry)throw new Error('선택한 엔진이 등록되지 않았습니다. 설치된 엔진을 선택하세요.');
  return entry;
}
