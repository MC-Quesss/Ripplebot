# Render one line with Piper to a WAV file, for tools/piper-say.
# usage: piper_render.py <model.onnx> <out.wav> <length-scale> <pitch> <text>
# Pitch above 1 raises the voice: the line is rendered that much slower, then
# marked to play that much faster, so the pace stays the same.
import os, sys, wave
from piper_tts import PiperVoice, SynthesisConfig

LEAD_IN_S = 0.5

model, out, length, pitch, text = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
voice = PiperVoice.load(model)
tmp = out + '.raw.wav'
with wave.open(tmp, 'wb') as w:
    voice.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=length * pitch))
with wave.open(tmp, 'rb') as r:
    params, frames = r.getparams(), r.readframes(r.getnframes())
# Lead-in silence: the audio device takes a moment to wake, and would clip
# the first word.
rate = int(params.framerate * pitch)
lead = b'\x00' * (int(rate * LEAD_IN_S) * params.sampwidth * params.nchannels)
with wave.open(out + '.part', 'wb') as w:
    w.setparams(params._replace(framerate=rate))
    w.writeframes(lead + frames)
os.replace(out + '.part', out)
