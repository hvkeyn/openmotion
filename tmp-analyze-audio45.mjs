import { decodeAudio, analyzeAudio, buildAudioTimeline } from 'file:///H:/PROJECTS/_worktrees/om-v2-slice2/skills/openmotion-recreate/assets/effects/pro/pro-audio.mjs';
const samples = decodeAudio('H:/PROJECTS/_research/pro-demo/montage-e2e/audio45.wav', process.env.HYPERFRAMES_FFMPEG_PATH);
const a = analyzeAudio(samples, 44100); const t = buildAudioTimeline(a);
console.log('samples', samples.length, 'dur', a.duration, 'bpm', t.bpm, 'beats', JSON.stringify((t.beats||[]).slice(0,8)));
console.log(JSON.stringify((t.timeline||[]).map(e=>({p:e.preset,peak:e.peak,start:e.start,end:e.end,int:e.intensity}))));
