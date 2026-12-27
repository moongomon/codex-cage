# Local dictation on the Cage host

[简体中文](README.md)

This optional configuration uses the multi-account HTTPS gateway. The browser captures mono PCM at 16 kHz and submits one same-origin request to `/api/dictation` when recording stops. The host checks for speech, transcribes in memory and returns text only. Normal draft storage rules apply. In General settings choose Mandarin, Traditional Chinese or English. Switching tabs cancels dictation. Live calls keep their existing transport.

## Installation

Run the commands from this directory on Linux x86-64 with Python 3.12. Check the model licenses first. Fetch the files on a connected build machine. Keep models and wheels out of Git.

1. Place `model.int8.onnx` and `tokens.txt` from the [quantized SenseVoice model](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07) in `model/`.
2. Extract `silero_vad/data/silero_vad.onnx` from the [silero-vad 6.2.0 wheel](https://pypi.org/project/silero-vad/6.2.0/) to `model/silero_vad.onnx`. Retain the license notice. Container user 65534 must be able to read the model directory and files.
3. Start with an empty `wheels/` directory and verify the files before building. If the dedicated network already exists, check that it is internal and skip network creation.

```sh
python3.12 -m pip download --only-binary=:all: --no-deps -d wheels numpy==2.4.2 opencc-python-reimplemented==0.1.7 sherpa-onnx==2.0.4 sherpa-onnx-core==2.0.4
sha256sum -c model.sha256
sha256sum -c wheels.sha256
docker network create --internal cage-dictation-private
docker compose up -d --build --wait
```

## Gateway and checks

- Attach only the recognizer and the HTTPS proxy to the network. The recognizer relies on the proxy for authentication. Keep its port private. Include [nginx.conf](nginx.conf) inside the Cage HTTPS `server`. Enable `auth_request`, `sub_filter` and a container DNS resolver. Set `$app` to the gateway upstream. Disable upstream HTML compression, request and response buffering, body logging and automatic retries.
- Confirm that `/ui-values.js` rejects anonymous requests and returns 200 for signed-in users. Keep this resource protected as the proxy uses it to check sessions. Run `nginx -t` before reloading. Deploy the WebUI with local dictation support and refresh to check the microphone label.
- Cross-site, expired and anonymous requests should return 403. Test a public speech sample and confirm the transcript appears once. With the service offline, check the error message and the original draft. Recordings can last from 0.2 to 60 seconds. To roll back, remove the Nginx snippet, reload and run `docker compose down`. Refresh the page to return to browser dictation.
