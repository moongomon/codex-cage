# 宿主机本地听写

[English](README.en.md)

这是可选的多账号 HTTPS 网关配置。浏览器录制单声道 16 kHz PCM，停止后只向同源的 `/api/dictation` 发送一次。宿主机检查人声，在内存中完成转写，仅返回文字。草稿继续遵循网页原有的保存规则。「设置」的常规选项可选择普通话、繁体中文或英语。切到其他标签页会取消听写。实时通话走原有通道。

## 安装

以下命令在本目录执行，适用于 Linux x86-64 和 Python 3.12。先核对模型许可。在可联网的构建环境中下载以下文件，模型及依赖不入库。

1. 将 [SenseVoice 的量化模型及词表](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07) 的 `model.int8.onnx` 和 `tokens.txt` 放入 `model/`。
2. 从 [silero-vad 6.2.0](https://pypi.org/project/silero-vad/6.2.0/) 的 wheel 提取 `silero_vad/data/silero_vad.onnx` 到 `model/silero_vad.onnx`。保留许可声明。模型目录及文件须允许容器用户 65534 读取。
3. 在空的 `wheels/` 中准备依赖，核验文件后再构建。若专用网络已存在，确认它是内部网络后跳过创建。

```sh
python3.12 -m pip download --only-binary=:all: --no-deps -d wheels numpy==2.4.2 opencc-python-reimplemented==0.1.7 sherpa-onnx==2.0.4 sherpa-onnx-core==2.0.4
sha256sum -c model.sha256
sha256sum -c wheels.sha256
docker network create --internal cage-dictation-private
docker compose up -d --build --wait
```

## 网关与验证

- 只将识别容器和 HTTPS 代理加入该网络。识别容器本身不做用户认证，不要发布端口。在 Nginx 的 Cage HTTPS `server` 中引入 [nginx.conf](nginx.conf)。需要 `auth_request`、`sub_filter`、容器 DNS resolver 和指向网关的 `$app`，上游 HTML 须关闭压缩。关闭请求和响应缓冲、请求体日志和自动重试。
- 先确认未登录访问 `/ui-values.js` 会被拒绝，登录后返回 200。该资源用于向网关核对登录状态，务必保持受保护。执行 `nginx -t` 后再重载。部署含本地听写的 WebUI，刷新后检查按钮提示。
- 跨站、未登录或登录过期的请求应返回 403。用公开样本验证草稿仅追加一次，停止服务时检查错误提示及原文保留。录音限制为 0.2 至 60 秒。撤销时移除 Nginx 片段并重载，再执行 `docker compose down`。刷新网页后恢复浏览器听写。
