// Separation models in engine-packages/stems. engines/track_stems.py downloads and checks the multi-track ones
// (tests/track-stems.test.mjs keeps the names in step); an installation from before them gets them on first use.
import {stat} from 'node:fs/promises';import path from 'node:path';
export const TWO_STEM_MODEL='model_bs_roformer_ep_317_sdr_12.9755.ckpt';
export const TRACK_MODEL='mvsep_mega_model_bs_roformer_53_stems_v1.ckpt';
export const TRACK_MODELS=Object.freeze([{file:TRACK_MODEL,bytes:1368919887},{file:'bs_roformer_strings_viperx_v1.ckpt',bytes:319749535}]);
/** Bytes the next multi-track separation has to download. */
export async function missingTrackBytes(modelPath){
  let missing=0;
  for(const {file,bytes} of TRACK_MODELS)if((await stat(path.join(modelPath,'stems',file)).catch(()=>null))?.size!==bytes)missing+=bytes;
  return missing;
}
