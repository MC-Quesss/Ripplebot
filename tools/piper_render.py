# Render one line with Piper to a WAV file, for tools/piper-say.
# usage: piper_render.py <model.onnx> <out.wav> <length-scale> <pitch> <text> [options]
# options, comma-separated: len=<x> (extra length scale), ns=<x> (noise scale:
# expressiveness), nw=<x> (noise width: timing variation), comb=<ms>:<gain>
# (a short comb echo that gives the voice a metallic ring).
# Pitch above 1 raises the voice: the line is rendered that much slower, then
# marked to play that much faster, so the pace stays the same.
import os, sys, wave
import numpy as np
from piper_tts import PiperVoice, SynthesisConfig

LEAD_IN_S = 0.5
# Piper renders near full scale, well above the Mac's own voices. Speech is
# set to this loudness (RMS of the voiced samples, 16-bit) so every voice
# sits at the same level as the Mac voices.
SPEECH_RMS = 4600

model, out, length, pitch, text = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
opts = dict(kv.split('=', 1) for kv in (sys.argv[6] if len(sys.argv) > 6 else '').split(',') if '=' in kv)
length *= float(opts.get('len', 1))
syn = {'length_scale': length * pitch}
if 'ns' in opts: syn['noise_scale'] = float(opts['ns'])
if 'nw' in opts: syn['noise_w_scale'] = float(opts['nw'])
voice = PiperVoice.load(model)
tmp = out + '.raw.wav'
with wave.open(tmp, 'wb') as w:
    voice.synthesize_wav(text, w, syn_config=SynthesisConfig(**syn))
with wave.open(tmp, 'rb') as r:
    params, frames = r.getparams(), r.readframes(r.getnframes())
if params.sampwidth == 2:
    a = np.frombuffer(frames, dtype='<i2').astype(np.float64)
    if 'comb' in opts:
        ms, gain = (float(v) for v in opts['comb'].split(':'))
        d, dry = int(params.framerate * ms / 1000), a.copy()
        for k in (1, 2, 3):
            if d * k < a.size: a[d * k:] += (gain ** k) * dry[:-d * k]
    voiced = a[np.abs(a) > 300]
    if voiced.size:
        a *= SPEECH_RMS / np.sqrt(np.mean(voiced ** 2))
        frames = np.clip(a, -32768, 32767).astype('<i2').tobytes()
# Lead-in silence: the audio device takes a moment to wake, and would clip
# the first word.
rate = int(params.framerate * pitch)
lead = b'\x00' * (int(rate * LEAD_IN_S) * params.sampwidth * params.nchannels)
with wave.open(out + '.part', 'wb') as w:
    w.setparams(params._replace(framerate=rate))
    w.writeframes(lead + frames)
os.replace(out + '.part', out)
