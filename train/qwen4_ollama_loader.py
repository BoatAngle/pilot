"""Load Ollama's MLX-format qwen4 blobs with mlx-vlm, without copying weights.

Ollama stores each tensor as its own safetensors file using names like
`X.weight`, `X.weight.scale`, `X.weight.global_scale`. mlx-vlm expects
`X.weight`, `X.scales`, `X.weight_scale_2` (ModelOpt NVFP4 convention:
output is multiplied by the global scale). Per-layer quantization mode is
inferred from packed shapes: weight_cols*32/scale_cols == 64 -> nvfp4 (g16,b4),
== 256 -> mxfp8 (g32,b8).
"""
import re
import mlx.core as mx
import mlx.nn as nn
import mlx_vlm.utils as U

_orig_load_safetensors = U._load_safetensors
_orig_load_model_weights = U.load_model_weights
NGRAM_SCALES = {}


def _rename(key: str) -> str:
    if key.endswith(".weight.scale"):
        return key[: -len(".weight.scale")] + ".scales"
    if key.endswith(".weight.global_scale"):
        return key[: -len(".weight.global_scale")] + ".weight_scale_2"
    return key


def _load_safetensors(path):
    return {_rename(k): v for k, v in _orig_load_safetensors(path).items()}


class ScaledQuantizedEmbedding(nn.Module):
    def __init__(self, inner, scale):
        super().__init__()
        self.inner = inner
        self.global_scale = scale
        self.freeze()

    def __call__(self, x):
        out = self.inner(x)
        return (out.astype(mx.float32) * self.global_scale).astype(out.dtype)


def _load_model_weights(model, config, weights, model_path, **kw):
    quant = {"group_size": 32, "bits": 8, "mode": "mxfp8"}
    for key in list(weights):
        if not key.endswith(".scales"):
            continue
        path = key[: -len(".scales")]
        w = weights.get(path + ".weight")
        if w is None:
            continue
        ratio = w.shape[-1] * 32 // weights[key].shape[-1]
        if ratio == 64:
            quant[path] = {"group_size": 16, "bits": 4, "mode": "nvfp4"}
        elif ratio == 256:
            quant[path] = {"group_size": 32, "bits": 8, "mode": "mxfp8"}
        else:
            raise ValueError(f"unknown packing for {path}: ratio {ratio}")
    # mlx-vlm only supports NVFP4 global scales on linears; handle embeddings here.
    for key in list(weights):
        if ".ngram_embedding." in key and key.endswith(".weight_scale_2"):
            NGRAM_SCALES[key[: -len(".weight_scale_2")]] = weights.pop(key)
    config["quantization"] = quant
    config["quantization_config"] = quant
    model = _orig_load_model_weights(model, config, weights, model_path, **kw)
    _wrap_ngram_shards(model)
    return model


def _wrap_ngram_shards(model):
    wrapped = 0
    for path, scale in NGRAM_SCALES.items():
        m = re.match(r"(.*)\.shards\.(\d+)$", path)
        parent_path, idx = m.group(1), int(m.group(2))
        parent = model
        for part in parent_path.split("."):
            parent = parent[int(part)] if part.isdigit() else getattr(parent, part)
        parent.shards[idx] = ScaledQuantizedEmbedding(parent.shards[idx], scale.astype(mx.float32))
        wrapped += 1
    print(f"[loader] quantized layers configured; wrapped {wrapped} n-gram shards with global scales")


def install():
    # Weights are already MLX-packed; skip ModelOpt checkpoint conversion.
    U.transform_quantized_weights = lambda weights, qc: (weights, None)
    U._load_safetensors = _load_safetensors
    U.load_model_weights = _load_model_weights
