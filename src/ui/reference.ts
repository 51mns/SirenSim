/** Local, source-only comparison. Never uploads files or interprets dBFS as SPL. */
import { synthesizeSiren, matchedPreview, clipStats } from '../sim/sirenTone';
import { analyze } from '../sim/spectra';

let activeAudio: HTMLAudioElement | null=null;
let activeUrl: string | null=null;
export function stopReferencePreview() {
  if(activeAudio){activeAudio.pause();activeAudio.removeAttribute('src');activeAudio.load();activeAudio=null;}
  if(activeUrl){URL.revokeObjectURL(activeUrl);activeUrl=null;}
}
function wav(data:Float32Array,sr:number) {
  const b=new ArrayBuffer(44+data.length*2), d=new DataView(b);
  const str=(o:number,s:string)=>{for(let i=0;i<s.length;i++)d.setUint8(o+i,s.charCodeAt(i));};
  str(0,'RIFF');d.setUint32(4,b.byteLength-8,true);str(8,'WAVE');str(12,'fmt ');
  d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,sr,true);
  d.setUint32(28,sr*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);str(36,'data');d.setUint32(40,data.length*2,true);
  const fade=Math.max(1,Math.floor(sr*.02));
  for(let i=0;i<data.length;i++)d.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,data[i]))*32767*Math.min(1,i/fade,(data.length-1-i)/fade)),true);
  return new Blob([b],{type:'audio/wav'});
}
export function referencePanel(onPlay:()=>void) {
  const root=document.createElement('details');
  const summary=document.createElement('summary');summary.textContent='音源の聴き比べ・録音の分析（任意）';root.append(summary);
  const p=document.createElement('p');p.className='note';
  p.textContent='旧合成音、新合成音、手元の録音を同じデジタルRMSで比較します。録音は端末内だけで解析します。録音時の距離・周囲の反射・マイク特性が含まれるため、実測SPLや純粋なスピーカー特性は得られません。端末音量は低めから。';root.append(p);
  const link=document.createElement('a');link.href='https://freesound.org/people/MrAuralization/sounds/168621/';link.target='_blank';link.rel='noopener noreferrer';link.textContent='実録音の例：Japanese Ambulance / MrAuralization（CC BY 4.0）';root.append(link);
  const file=document.createElement('input');file.type='file';file.accept='audio/*,.wav,.mp3,.m4a';file.setAttribute('aria-label','比較用の音声ファイル');root.append(file);
  const offset=document.createElement('input');offset.type='number';offset.min='0';offset.step='0.5';offset.value='0';offset.setAttribute('aria-label','録音開始秒');
  const label=document.createElement('label');label.textContent='録音の開始秒：';label.append(offset);root.append(label);
  const status=document.createElement('p');status.className='note';root.append(status);
  const audio=document.createElement('audio');audio.controls=true;audio.preload='none';audio.style.width='100%';root.append(audio);
  const buttons=document.createElement('div');buttons.className='actions';root.append(buttons);
  const names=['旧合成音','新合成音','読み込んだ録音'];
  const controls=names.map(name=>{const b=document.createElement('button');b.type='button';b.className='btn small';b.textContent=name;buttons.append(b);return b;});
  const sr=44100;
  let decoded:AudioBuffer|null=null, token=0, clips:Float32Array[]=[];
  const table=document.createElement('table');table.className='assump';root.append(table);
  function rebuild() {
    stopReferencePreview();
    const begin=Math.max(0,Math.min(decoded?Math.max(0,decoded.duration-.2):0,Number(offset.value)||0));
    offset.value=String(begin);
    const duration=decoded?Math.min(5.2,decoded.duration-begin):5.2;
    const raw=[synthesizeSiren('classic',sr,duration),synthesizeSiren('modulated',sr,duration)];
    if(decoded)raw.push(decoded.getChannelData(0).slice(Math.floor(begin*sr),Math.floor((begin+duration)*sr)));
    clips=matchedPreview(raw);
    controls[2].disabled=!decoded;
    table.replaceChildren();
    const head=document.createElement('tr');
    for(const s of ['音源','770/960Hz帯の比率','2倍音付近の比率','比較時RMS']){const th=document.createElement('th');th.textContent=s;head.append(th);}table.append(head);
    for(let i=0;i<raw.length;i++){
      const a=analyze(raw[i],sr,0,[770,960,1540,1920]);
      const share=(j:number)=>100*(10**((a.bands[j]+a.aRelDb)/10)+10**((a.bands[j+1]+a.aRelDb)/10));
      const tr=document.createElement('tr');
      for(const s of [names[i],share(0).toFixed(1)+'%',share(2).toFixed(1)+'%',(20*Math.log10(Math.max(1e-12,clipStats(clips[i]).rms))).toFixed(1)+' dBFS']){
        const td=document.createElement('td');td.textContent=s;tr.append(td);
      }table.append(tr);
    }
    status.textContent='最大5.2秒・録音は左/第1チャンネル。帯域比は聴覚フィルターの概算（重複あり）で、厳密な倍音比ではありません。';
  }
  controls.forEach((b,i)=>b.onclick=()=>{
    if(!clips[i])return;onPlay();stopReferencePreview();
    activeUrl=URL.createObjectURL(wav(clips[i],sr));activeAudio=audio;audio.src=activeUrl;
    audio.play().catch(()=>{status.textContent='再生ボタンから再生してください。';});
  });
  audio.onplay=()=>{onPlay();activeAudio=audio;};
  file.onchange=async()=>{
    const f=file.files?.[0], generation=++token;decoded=null;
    if(!f){rebuild();return;}
    if(f.size>16*1024*1024){status.textContent='16MB以下の短い音源を選んでください。';controls[2].disabled=true;return;}
    try{
      stopReferencePreview();status.textContent='端末内で解析中';controls[2].disabled=true;
      const buf=await new OfflineAudioContext(1,1,sr).decodeAudioData(await f.arrayBuffer());
      if(generation!==token)return;
      if(buf.duration<.2)throw new Error('録音が短すぎます');
      decoded=buf;offset.max=String(Math.max(0,buf.duration-.2));offset.value='0';rebuild();
    }catch{if(generation===token){decoded=null;rebuild();status.textContent='音声を読み込めませんでした。WAVやMP3を試してください。';}}
  };
  offset.onchange=()=>rebuild();
  controls[2].disabled=true;
  root.addEventListener('toggle',()=>{if(root.open&&!clips.length)rebuild();if(!root.open)stopReferencePreview();});
  return root;
}
