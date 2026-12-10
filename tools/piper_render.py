# Render one line with Piper to a WAV file, for tools/piper-say.
# usage: piper_render.py <model.onnx> <out.wav> <length-scale> <pitch> <text>
# Pitch above 1 raises the voice: the line is rendered that much slower, then
# marked to play that much faster, so the pace stays the same.
import sys, wave
from piper_tts import PiperVoice, SynthesisConfig

model, out, length, pitch, text = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
voice = PiperVoice.load(model)
tmp = out + '.raw.wav'
with wave.open(tmp, 'wb') as w:
    voice.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=length * pitch))
with wave.open(tmp, 'rb') as r:
    params, frames = r.getparams(), r.readframes(r.getnframes())
with wave.open(out, 'wb') as w:
    w.setparams(params._replace(framerate=int(params.framerate * pitch)))
    w.writeframes(frames)
