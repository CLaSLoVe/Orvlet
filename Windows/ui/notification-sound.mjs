// Small locally synthesized cues keep notification playback independent from
// media playback, browser profiles and Windows' installed sound packs.
const tones = {slowRise:[392,494,587],ripples:[659,523,659],harp:[523,659,784],canopy:[587,740,659,880],
  bamboo:[660,880],complete:[523,784,1046],input:[440],pop:[392,784],keys:[880,698],tink:[1318],glass:[1046,784]};
let audio;
export async function playCue({tone,volume = 0.14}) {
  if (!Object.hasOwn(tones,tone)) return;
  audio ||= new AudioContext();
  await audio.resume();
  const start=audio.currentTime;
  for (const [i,hz] of tones[tone].entries()) {
    const at=start+i*0.14, oscillator=audio.createOscillator(), envelope=audio.createGain();
    oscillator.frequency.value=hz;
    envelope.gain.setValueAtTime(0.0001,at);
    envelope.gain.exponentialRampToValueAtTime(volume,at+0.015);
    envelope.gain.exponentialRampToValueAtTime(0.0001,at+0.24);
    oscillator.connect(envelope).connect(audio.destination);
    oscillator.start(at); oscillator.stop(at+0.25);
  }
}
