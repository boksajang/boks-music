// ACE Music V1 Flash: pinned program release and model repository. The weights stay on the official
// repository; the user's PC downloads them (the app never ships them). Licence: the weights' community
// licence asks for a visible 'ACE Music' link where music is made or played (shown in the sidebar while the
// engine is installed).
import path from 'node:path';
export const aceCatalog=Object.freeze({
  version:'0.1.2',
  program:{url:'https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/download/v0.1.2/acemusic-windows-amd64.zip',sha256:'94ade24914336d7b724b71d5c79c3fd58ea8a347d3b7f499ef311661af925288',bytes:4157744,executable:'acemusic.exe'},
  // The model folders the NVIDIA configuration loads (acemusic download picks them for this PC; ~8.7 GB). Language model:
  // lm-int8 on most cards, lm-fp8 on 8 GB RTX 40, lm-mxfp8 on 8 GB RTX 50, lm-int4 below that, lm (BF16) unquantized.
  models:{repository:'ACE-Music/ACE-Music-V1-Flash',revision:'24af681c6be59f85cca8213a898de2e0b854ea04',folders:['dit','decoder'],languageModel:/^lm(-(int8|int4|fp8|mxfp8))?$/},
  link:'https://acemusic.ai',
  // NVIDIA on Windows (vLLM + PyTorch). 10–11 GB cards use the INT8 language model, 8–9 GB cards load one model at a time.
  // requiredDiskGB: ACE Music itself; the shared Stem and lyric parts are counted in install-space.mjs.
  minimumVramGB:8,lowVramBelowGB:12,stagedBelowGB:10,requiredDiskGB:25,
  // Windows MAX_PATH (260): files lie up to 181 characters below the engine folder (vLLM's kernel tables;
  // its deeper Mamba tables are removed after installing, see ace-installer.mjs), so the engine folder itself may be at most this long (tests/ace-engine.test.mjs).
  maxEngineRootLength:75,
});
// Short folder names on purpose (see maxEngineRootLength).
export const aceRoots=modelPath=>{
  const root=path.join(modelPath,'ace'),at=(...parts)=>path.join(root,...parts);
  return {root,executable:at('acemusic.exe'),receipt:at('install-state.json'),runtime:at('r'),venv:at('v'),python:at('v','Scripts','python.exe'),pythons:at('py'),cache:at('c'),uvCache:at('uvc'),config:at('cfg'),data:at('d'),home:at('home'),temp:at('tmp'),songs:at('s'),models:path.join(modelPath,'models','ace-music')};
};
export const acePathProblem=modelPath=>path.resolve(modelPath).length>aceCatalog.maxEngineRootLength
  ?`엔진 폴더 경로가 너무 깁니다 (${path.resolve(modelPath).length}자, 최대 ${aceCatalog.maxEngineRootLength}자). Windows 경로 길이 제한 때문에 ACE Music이 동작하지 않습니다. 앱 폴더를 더 짧은 위치(예: D:\\Boks Music)로 옮긴 뒤 다시 시도하세요.`:'';
// Every location ACE, uv, Python, Hugging Face, vLLM and the CUDA libraries would otherwise put in the user
// profile lives in the engine folder. vLLM's newer AOT compile cache nests too deep for MAX_PATH; the older
// layout is used instead.
export function aceEnvironment(modelPath,base=process.env){
  const roots=aceRoots(modelPath),c=(...parts)=>path.join(roots.cache,...parts);
  // Triton reads its folders through the system code page: under a Korean folder name they are given relative to the
  // working folder every ACE process runs in (roots.root).
  const triton=(...parts)=>/^[\x20-\x7e]*$/.test(roots.root)?c(...parts):path.relative(roots.root,c(...parts));
  const env={...base};
  for(const key of Object.keys(env))if(/^(ANTHROPIC|OPENAI|HF_TOKEN|HUGGING_FACE_HUB_TOKEN|ACEMUSIC_)/i.test(key))delete env[key];
  return {...env,
    ACEMUSIC_RUNTIME_DIR:roots.runtime,XDG_CONFIG_HOME:roots.config,XDG_DATA_HOME:roots.data,XDG_CACHE_HOME:c('x'),HOME:roots.home,
    UV_CACHE_DIR:roots.uvCache,UV_PYTHON_INSTALL_DIR:roots.pythons,UV_PYTHON_BIN_DIR:path.join(roots.root,'uvb'),UV_TOOL_DIR:path.join(roots.root,'uvt'),UV_TOOL_BIN_DIR:path.join(roots.root,'uvb'),UV_NO_MODIFY_PATH:'1',UV_PYTHON_INSTALL_REGISTRY:'0',
    HF_HOME:c('hf'),HF_HUB_CACHE:c('hf','hub'),HF_XET_CACHE:c('hf','xet'),HF_HUB_DISABLE_TELEMETRY:'1',
    TORCH_HOME:c('torch'),TORCH_EXTENSIONS_DIR:c('ext'),TORCHINDUCTOR_CACHE_DIR:c('i'),TRITON_HOME:triton('th'),TRITON_CACHE_DIR:triton('t'),CUDA_CACHE_PATH:c('nv'),
    VLLM_CACHE_ROOT:c('v'),VLLM_CONFIG_ROOT:c('vc'),VLLM_USE_AOT_COMPILE:'0',VLLM_NO_USAGE_STATS:'1',DO_NOT_TRACK:'1',
    FLASHINFER_WORKSPACE_BASE:c('fi'),NUMBA_CACHE_DIR:c('nb'),MPLCONFIGDIR:c('mpl'),PIP_CACHE_DIR:c('pip'),
    TEMP:roots.temp,TMP:roots.temp,TMPDIR:roots.temp,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1'};
}
