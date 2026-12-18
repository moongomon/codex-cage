"""Local inference only. Read text from the parent pipe, never from a URL."""
import base64
import json
from pathlib import Path
import sys

root = Path(sys.argv[1])
sys.path.insert(0, str(root / 'lib'))
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

ort.disable_telemetry_events()
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
model = ort.InferenceSession(str(root / 'model_quantized.onnx'), options, providers=['CPUExecutionProvider'])
tokenizer = Tokenizer.from_file(str(root / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=128)
tokenizer.enable_padding(pad_id=1, pad_token='<pad>')


def encode(texts):
    tokens = tokenizer.encode_batch(['query: ' + text for text in texts])
    mask = np.array([t.attention_mask for t in tokens], dtype=np.int64)
    inputs = dict(input_ids=np.array([t.ids for t in tokens], dtype=np.int64),
                  attention_mask=mask, token_type_ids=np.zeros_like(mask))
    hidden = model.run(None, {i.name: inputs[i.name] for i in model.get_inputs()})[0]
    pooled = (hidden * mask[:, :, None]).sum(axis=1)
    vectors = pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12)
    return [base64.b64encode(row.tobytes()).decode('ascii') for row in vectors.astype('<f4')]


for line in sys.stdin:
    batch = json.loads(line)
    print(json.dumps([v for i in range(0, len(batch), 8) for v in encode(batch[i:i+8])]), flush=True)
