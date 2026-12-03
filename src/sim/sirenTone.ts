import { SIREN } from './assumptions';
import type { ToneStyle } from './types';

/** The active-tone SPL is the total unweighted RMS before spectral propagation.
 * Both profiles retain equal RMS; changing timbre alone does not amplify the tone.
 * The 10 Hz tremolo models beating/amplitude variation, not a measured FM waveform.
 */
export function toneProfile(style: ToneStyle) {
  const harmonics = style === 'modulated' ? SIREN.modulatedHarmonics.value : SIREN.harmonics.value;
  const depth = style === 'modulated' ? SIREN.tremoloDepth.value : 0;
  const sum = harmonics.reduce((s,h)=>s+h*h,0);
  return { harmonics, depth, tremoloHz:SIREN.tremoloHz.value,
    harmonicRms:Math.sqrt(sum/2), modulationRms:Math.sqrt(1+depth*depth/2),
    fundamentalBandDb:10*Math.log10(harmonics[0]**2/sum) };
}
/** Dry reference for comparison; normalized active-tone RMS, 6 ms tone transitions. */
export function synthesizeSiren(style: ToneStyle, sampleRate: number, seconds: number) {
  const p = toneProfile(style), d=SIREN.toneDuration.value;
  const data = new Float32Array(Math.floor(sampleRate*seconds));
  for(let i=0;i<data.length;i++){
    const t=i/sampleRate, index=Math.floor(t/d), phase=t-index*d;
    const current=index%2===0?SIREN.freqHigh.value:SIREN.freqLow.value;
    const other=index%2===0?SIREN.freqLow.value:SIREN.freqHigh.value;
    const mix=Math.min(1,phase/.006);
    let x=0;
    for(let k=0;k<p.harmonics.length;k++){
      x+=p.harmonics[k]*(mix*Math.cos(2*Math.PI*current*(k+1)*t)+(1-mix)*(index===0?0:Math.cos(2*Math.PI*other*(k+1)*t)));
    }
    data[i]=x*(1+p.depth*Math.cos(2*Math.PI*p.tremoloHz*t))/(p.harmonicRms*p.modulationRms);
  }
  return data;
}

/** Shared conservative digital RMS for source-only comparisons, not ear SPL. */
export function clipStats(data: Float32Array) {
  let square=0, peak=0;
  for(const x of data) { square+=x*x; peak=Math.max(peak,Math.abs(x)); }
  return {rms:Math.sqrt(square/Math.max(1,data.length)),peak};
}
export function matchedPreview(clips: Float32Array[]) {
  const stats=clips.map(clipStats);
  const target=Math.min(10**(-30/20),...stats.map(s=>s.peak>0?10**(-12/20)*s.rms/s.peak:Infinity));
  return clips.map((clip,i)=>Float32Array.from(clip,x=>stats[i].rms>1e-8?x*target/stats[i].rms:0));
}
